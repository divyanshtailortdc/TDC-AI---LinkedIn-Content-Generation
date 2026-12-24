import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import ts from 'typescript'

/**
 * Every Server Action and API route can be called directly with any
 * arguments, so each must check who is calling before doing anything. These
 * tests read the source and fail when an exported action does not start with
 * requireUser() (or an API route with getSessionUser()), so a new action
 * cannot ship without it.
 *
 * "Start with" means the check runs before any try block: requireUser()
 * redirects by throwing, and a surrounding catch would swallow it.
 */

const SRC = path.join(process.cwd(), 'src')

/** Actions that deliberately need no signed-in user, and why. */
const PUBLIC_ACTIONS: Record<string, string> = {
  signOutAction: 'ending a session that may already be gone'
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return /\.tsx?$/.test(entry.name) ? [full] : []
  })
}

function parse(file: string) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
}

function isUseServerFile(source: ts.SourceFile) {
  const first = source.statements[0]
  return (
    !!first &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === 'use server'
  )
}

function exportedFunctions(source: ts.SourceFile) {
  return source.statements.filter(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) &&
      !!statement.name &&
      !!statement.body &&
      !!statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
  )
}

function callsFunction(node: ts.Node, name: string): boolean {
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name
  ) {
    return true
  }
  return ts.forEachChild(node, child => callsFunction(child, name)) ?? false
}

/** True when `name()` is called by a top-level statement before any try block or return. */
function checksFirst(fn: ts.FunctionDeclaration, name: string) {
  for (const statement of fn.body!.statements) {
    if (ts.isTryStatement(statement)) return false
    if (callsFunction(statement, name)) return true
    if (ts.isReturnStatement(statement)) return false
  }
  return false
}

const relative = (file: string) => path.relative(process.cwd(), file)

describe('every Server Action checks the session first', () => {
  const files = walk(SRC).map(parse).filter(isUseServerFile)

  it('finds the action files', () => {
    assert.ok(
      files.length >= 10,
      `only ${files.length} 'use server' files found`
    )
  })

  for (const source of files) {
    for (const fn of exportedFunctions(source)) {
      const name = fn.name!.text
      it(`${relative(source.fileName)}: ${name}`, () => {
        if (name in PUBLIC_ACTIONS) return
        assert.ok(
          checksFirst(fn, 'requireUser'),
          `${name} must call requireUser() before any try block`
        )
      })
    }
  }
})

describe('every API route checks the session first', () => {
  const routes = walk(path.join(SRC, 'app', 'api'))
    .filter(file => file.endsWith('route.ts'))
    // Better Auth's own endpoints are the way in.
    .filter(file => !file.includes(`${path.sep}auth${path.sep}`))
    // Called by a scheduler, never a signed-in user; checked below instead.
    .filter(file => !file.includes(`${path.sep}cron${path.sep}`))
    // Called by the Cloudflare Email Worker; checked below instead.
    .filter(file => !file.includes(`${path.sep}mail${path.sep}inbound${path.sep}`))
    // Fetched by Buffer with a signed link; checked below instead.
    .filter(file => !file.includes(`${path.sep}publishing-media${path.sep}`))
    // Called by Bundle.social with a signed body; checked below instead.
    .filter(file => !file.includes(`${path.sep}webhooks${path.sep}bundle-social${path.sep}`))
    // Opened from the weekly email without signing in: its token is the
    // key, and it can only turn that email off; checked below instead.
    .filter(file => !file.includes(`${path.sep}email${path.sep}unsubscribe${path.sep}`))
    // The help pages' text, for docs search: as public as /docs itself, and
    // reads no account data. (Search by meaning, /api/docs/search, is checked.)
    .filter(
      file =>
        !file.includes(`${path.sep}docs${path.sep}search-index${path.sep}`)
    )
    .map(parse)

  for (const source of routes) {
    for (const fn of exportedFunctions(source)) {
      it(`${relative(source.fileName)}: ${fn.name!.text}`, () => {
        assert.ok(
          checksFirst(fn, 'getSessionUser'),
          `${fn.name!.text} must call getSessionUser() before any try block`
        )
      })
    }
  }
})

describe('the inbound mail webhook checks its signature first', () => {
  const routes = walk(path.join(SRC, 'app', 'api', 'mail', 'inbound'))
    .filter(file => file.endsWith('route.ts'))
    .map(parse)

  it('finds the webhook route', () => {
    assert.strictEqual(routes.length, 1, 'no inbound mail route found')
  })

  for (const source of routes) {
    for (const fn of exportedFunctions(source)) {
      it(`${relative(source.fileName)}: ${fn.name!.text}`, () => {
        assert.ok(
          checksFirst(fn, 'signatureError'),
          `${fn.name!.text} must call signatureError() before any try block`
        )
      })
    }
  }
})

describe('the publishing image route checks its signed token first', () => {
  const routes = walk(path.join(SRC, 'app', 'api', 'publishing-media'))
    .filter(file => file.endsWith('route.ts'))
    .map(parse)

  it('finds the image and video routes', () => {
    assert.strictEqual(routes.length, 2, 'publishing media routes not found')
  })

  for (const source of routes) {
    for (const fn of exportedFunctions(source)) {
      it(`${relative(source.fileName)}: ${fn.name!.text}`, () => {
        assert.ok(
          checksFirst(fn, 'verifyMediaToken'),
          `${fn.name!.text} must call verifyMediaToken() before any try block`
        )
      })
    }
  }
})

describe('the Bundle.social webhook checks its signature first', () => {
  const routes = walk(path.join(SRC, 'app', 'api', 'webhooks', 'bundle-social'))
    .filter(file => file.endsWith('route.ts'))
    .map(parse)

  it('finds the webhook route', () => {
    assert.strictEqual(routes.length, 1, 'no Bundle.social webhook route found')
  })

  for (const source of routes) {
    for (const fn of exportedFunctions(source)) {
      it(`${relative(source.fileName)}: ${fn.name!.text}`, () => {
        assert.ok(
          checksFirst(fn, 'verifyWebhookSignature'),
          `${fn.name!.text} must call verifyWebhookSignature() before any try block`
        )
      })
    }
  }
})

describe('the unsubscribe link can only turn the weekly email off', () => {
  const file = path.join(SRC, 'app', 'api', 'email', 'unsubscribe', 'route.ts')
  const text = fs.readFileSync(file, 'utf8')

  it('acts only through the token, and imports nothing else that reads or writes data', () => {
    const imports = [...text.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])
    assert.deepStrictEqual(imports.sort(), ['@/lib/performance/weekly-digest', '@/lib/settings-path'])
    assert.match(text, /import \{ unsubscribeWeekly \} from '@\/lib\/performance\/weekly-digest'/)
    // GET only shows the button: mail scanners open links.
    const get = text.slice(text.indexOf('export function GET'), text.indexOf('export async function POST'))
    assert.ok(!get.includes('unsubscribeWeekly'), 'GET must not unsubscribe')
  })
})

describe('every cron route checks its secret first', () => {
  const routes = walk(path.join(SRC, 'app', 'api', 'cron'))
    .filter(file => file.endsWith('route.ts'))
    .map(parse)

  it('finds the cron routes', () => {
    assert.ok(routes.length >= 1, 'no cron route found')
  })

  for (const source of routes) {
    for (const fn of exportedFunctions(source)) {
      it(`${relative(source.fileName)}: ${fn.name!.text}`, () => {
        assert.ok(
          checksFirst(fn, 'authorized'),
          `${fn.name!.text} must call authorized() before any try block`
        )
      })
    }
  }
})
