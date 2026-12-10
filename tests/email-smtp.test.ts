import assert from 'node:assert'
import net, { type AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import {
  EmailSendError,
  emailErrorText,
  isTransientSmtpError,
  sendEmail,
  smtpProblem,
  transportOptions,
  type SmtpSettings
} from '../src/lib/email/smtp'

const FROM = 'TDC Commerce <noreply@example.test>'
const gmail = (appEnv: SmtpSettings['appEnv']): SmtpSettings => ({
  appEnv,
  host: 'smtp.gmail.com',
  port: 587,
  user: 'noreply@example.test',
  password: 'app-password',
  from: FROM
})
const catcher: SmtpSettings = {
  appEnv: 'development',
  host: 'localhost',
  port: 5025,
  from: FROM
}
const message = {
  to: 'someone@example.test',
  subject: '482913 is your Content Engine verification code',
  html: '<p>482913</p>',
  text: 'Your code: 482913'
}

/** The fields of an error, for assert.rejects. */
async function failureOf(promise: Promise<unknown>): Promise<EmailSendError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof EmailSendError, String(error))
    return error
  }
  throw new Error('expected the send to fail')
}

/**
 * A scripted SMTP server on 127.0.0.1: answers each command with
 * `replies[VERB]` (250 OK otherwise); a greeting other than 220 hangs up.
 */
async function fakeSmtpServer(
  greeting: string,
  replies: Record<string, string> = {}
) {
  let connections = 0
  const server = net.createServer(socket => {
    connections++
    socket.on('error', () => undefined)
    socket.write(`${greeting}\r\n`)
    if (!greeting.startsWith('220')) {
      socket.end()
      return
    }
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk.toString()
      let end
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const verb = line.split(' ')[0]!.toUpperCase()
        if (verb === 'QUIT') {
          socket.end('221 Bye\r\n')
          return
        }
        socket.write(`${replies[verb] ?? '250 OK'}\r\n`)
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    settings: {
      appEnv: 'development',
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      from: FROM
    } satisfies SmtpSettings,
    connections: () => connections,
    close: () => new Promise(resolve => server.close(resolve))
  }
}

describe('smtpProblem', () => {
  it('accepts Gmail with a user and password, in every environment', () => {
    for (const appEnv of ['development', 'staging', 'production'] as const) {
      assert.strictEqual(smtpProblem(gmail(appEnv)), null)
    }
  })

  it('names what is missing', () => {
    assert.match(
      smtpProblem({ ...gmail('production'), host: undefined })!,
      /SMTP_HOST/
    )
    assert.match(
      smtpProblem({ ...gmail('production'), from: undefined })!,
      /SMTP_FROM/
    )
    assert.match(
      smtpProblem({ ...gmail('production'), password: undefined })!,
      /SMTP_PASSWORD/
    )
  })

  it('allows no sign-in only to localhost in development', () => {
    assert.strictEqual(smtpProblem(catcher), null)
    assert.strictEqual(smtpProblem({ ...catcher, host: '127.0.0.1' }), null)
    assert.match(
      smtpProblem({ ...catcher, appEnv: 'production' })!,
      /SMTP_USER/
    )
    assert.match(smtpProblem({ ...catcher, appEnv: 'staging' })!, /SMTP_USER/)
    assert.match(
      smtpProblem({ ...catcher, host: 'smtp.gmail.com' })!,
      /SMTP_USER/
    )
    assert.match(
      smtpProblem({ ...catcher, host: 'mail.local.example' })!,
      /SMTP_USER/
    )
  })
})

describe('transportOptions', () => {
  it('requires STARTTLS with a verified certificate on 587 in production', () => {
    const options = transportOptions(gmail('production'))
    assert.strictEqual(options.secure, false)
    assert.strictEqual(options.requireTLS, true)
    assert.strictEqual(options.ignoreTLS, undefined)
    assert.strictEqual(options.tls?.minVersion, 'TLSv1.2')
    assert.strictEqual(options.tls?.rejectUnauthorized, undefined)
    assert.deepStrictEqual(options.auth, {
      user: 'noreply@example.test',
      pass: 'app-password'
    })
  })

  it('uses TLS from the start on 465', () => {
    const options = transportOptions({ ...gmail('production'), port: 465 })
    assert.strictEqual(options.secure, true)
    assert.strictEqual(options.requireTLS, false)
  })

  it('never sends plain text outside development, not even to localhost', () => {
    for (const appEnv of ['staging', 'production'] as const) {
      const options = transportOptions({ ...catcher, appEnv })
      assert.strictEqual(options.requireTLS, true, appEnv)
      assert.strictEqual(options.ignoreTLS, undefined, appEnv)
    }
  })

  it('talks plain SMTP to the local catcher in development', () => {
    const options = transportOptions(catcher)
    assert.strictEqual(options.secure, false)
    assert.strictEqual(options.ignoreTLS, true)
    assert.strictEqual(options.requireTLS, undefined)
    assert.strictEqual(options.auth, undefined)
  })
})

describe('isTransientSmtpError', () => {
  const smtpError = (code: string, responseCode?: number) =>
    Object.assign(new Error('failed'), { code, responseCode })

  it('retries connection failures and "try again later" replies', () => {
    assert.ok(isTransientSmtpError(smtpError('ECONNECTION')))
    assert.ok(isTransientSmtpError(smtpError('ETIMEDOUT')))
    assert.ok(isTransientSmtpError(smtpError('EPROTOCOL', 421)))
    assert.ok(isTransientSmtpError(smtpError('EENVELOPE', 451)))
  })

  it('does not retry what fails the same way every time', () => {
    assert.ok(!isTransientSmtpError(smtpError('EAUTH', 535)))
    assert.ok(!isTransientSmtpError(smtpError('EENVELOPE', 550)))
    assert.ok(!isTransientSmtpError(new Error('boom')))
    assert.ok(!isTransientSmtpError('boom'))
  })
})

describe('emailErrorText', () => {
  it('hides addresses', () => {
    const text = emailErrorText(
      new Error('550 5.1.1 <jane.doe+x@company.example>: Recipient rejected')
    )
    assert.ok(!text.includes('jane.doe'), text)
    assert.match(text, /<address>/)
  })
})

describe('sendEmail', () => {
  it('in development without SMTP, sends nothing and logs no code or address', async () => {
    const warnings: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '))
    try {
      const id = await sendEmail(message, { appEnv: 'development', port: 587 })
      assert.strictEqual(id, null)
    } finally {
      console.warn = warn
    }
    assert.strictEqual(warnings.length, 1)
    assert.match(warnings[0]!, /SMTP_HOST is not set/)
    assert.ok(!warnings[0]!.includes('482913'), warnings[0])
    assert.ok(!warnings[0]!.includes('someone@'), warnings[0])
  })

  it('in production without SMTP, fails', async () => {
    const error = await failureOf(
      sendEmail(message, { appEnv: 'production', port: 587 })
    )
    assert.match(error.message, /not configured: SMTP_HOST/)
  })

  it('tries once more after a "try again later" reply', async () => {
    const server = await fakeSmtpServer('421 4.3.2 Service not available')
    try {
      const started = Date.now()
      const error = await failureOf(sendEmail(message, server.settings))
      assert.strictEqual(server.connections(), 2)
      assert.ok(Date.now() - started >= 1_400, 'waited before the retry')
      assert.strictEqual(error.responseCode, 421)
    } finally {
      await server.close()
    }
  })

  it('does not retry a refused password, and logs no password', async () => {
    const server = await fakeSmtpServer('220 fake ESMTP', {
      EHLO: '250-fake\r\n250 AUTH PLAIN LOGIN',
      AUTH: '535 5.7.8 Username and Password not accepted'
    })
    try {
      const error = await failureOf(
        sendEmail(message, {
          ...server.settings,
          user: 'noreply@example.test',
          password: 'secret-app-password'
        })
      )
      assert.strictEqual(server.connections(), 1)
      assert.strictEqual(error.code, 'EAUTH')
      assert.strictEqual(error.responseCode, 535)
      assert.ok(!error.message.includes('secret-app-password'), error.message)
    } finally {
      await server.close()
    }
  })

  it('hides the recipient a refusal quotes', async () => {
    const server = await fakeSmtpServer('220 fake ESMTP', {
      RCPT: '550 5.1.1 <someone@example.test>: Recipient address rejected'
    })
    try {
      const error = await failureOf(sendEmail(message, server.settings))
      assert.strictEqual(server.connections(), 1)
      assert.strictEqual(error.responseCode, 550)
      assert.ok(!error.message.includes('someone@'), error.message)
    } finally {
      await server.close()
    }
  })
})
