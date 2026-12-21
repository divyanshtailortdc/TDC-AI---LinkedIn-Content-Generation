import type { UIMessage } from 'ai'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import { PDFDocument } from 'pdf-lib'
import {
  CHAT_FILE_LIMITS,
  chatFileIdOf,
  chatFileOf,
  chatFileProblem,
  cleanChatFileName,
  UNSUPPORTED_FILE
} from '../src/lib/assistant/chat-files'
import { pdfProblem } from '../src/lib/assistant/chat-files-server'
import { chatTitle, readableParts } from '../src/lib/assistant/chats'
import {
  cleanAssistantMessages,
  withChatFiles,
  type ChatFileLoader
} from '../src/lib/assistant/history'
import { chooseChatFiles } from '../src/lib/assistant/file-ideas'
import { transcriptOf } from '../src/lib/assistant/summary'
import {
  cleanFileIdeas,
  type GuardFile
} from '../src/lib/ai/skills/file-ideation/guard'
import type {
  FileIdeaOutput,
  FileIdeasOutput
} from '../src/lib/ai/skills/file-ideation/schema'
import { renderIdeaEvidence } from '../src/lib/ai/skills/shared/evidence'
import { chatFileValueOf } from '../src/lib/media/image-store'

const ID = '00000000-0000-4000-8000-0000000000f1'
const ACCOUNT = '00000000-0000-4000-8000-000000000002'
const CHAT = '00000000-0000-4000-8000-0000000000c0'
const pdf = (n = 1) => ({
  type: 'file' as const,
  mediaType: 'application/pdf',
  filename: `report-${n}.pdf`,
  url: `robin-file:${ID.slice(0, -1)}${n}.pdf`
})
const user = (id: string, parts: UIMessage['parts']): UIMessage => ({
  id,
  role: 'user',
  parts
})
const answer = (id: string): UIMessage => ({
  id,
  role: 'assistant',
  parts: [{ type: 'text', text: 'ok' }]
})

describe('Robin chat file rules', () => {
  it('takes PDFs and images up to the size limit', () => {
    assert.equal(chatFileProblem({ type: 'application/pdf', size: 1000 }), null)
    assert.equal(chatFileProblem({ type: 'image/webp', size: 1000 }), null)
    assert.equal(chatFileProblem({ type: 'text/html', size: 10 }), UNSUPPORTED_FILE)
    assert.match(String(chatFileProblem({ type: 'image/png', size: 0 })), /empty/)
    assert.match(
      String(
        chatFileProblem({
          type: 'image/png',
          size: CHAT_FILE_LIMITS.maxBytes + 1
        })
      ),
      /over 10 MB/
    )
  })

  it('reads only its own references, with a type that matches', () => {
    assert.equal(chatFileIdOf(`robin-file:${ID}.pdf`), `${ID}.pdf`)
    assert.equal(chatFileIdOf(`robin-file:../${ID}.pdf`), null)
    assert.equal(chatFileIdOf('data:application/pdf;base64,AAAA'), null)
    assert.equal(chatFileIdOf('https://example.com/a.pdf'), null)
    assert.ok(chatFileOf(pdf()))
    assert.equal(chatFileOf({ ...pdf(), mediaType: 'image/png' }), null)
    assert.equal(chatFileOf({ ...pdf(), type: 'text' }), null)
    assert.equal(cleanChatFileName('  a\u0000b.pdf '), 'ab.pdf')
    assert.equal(cleanChatFileName(''), 'file')
    assert.equal(cleanChatFileName('x'.repeat(300)).length, 120)
  })

  it('names a file only inside its own chat and identity', () => {
    assert.equal(
      chatFileValueOf(ACCOUNT, CHAT, `${ID}.pdf`),
      `storage://assistant/${ACCOUNT}/${CHAT}/${ID}.pdf`
    )
    assert.equal(chatFileValueOf(ACCOUNT, CHAT, `../${ID}.pdf`), null)
    assert.equal(chatFileValueOf(ACCOUNT, '../x', `${ID}.pdf`), null)
    assert.equal(chatFileValueOf('uploads', CHAT, `${ID}.pdf`), null)
  })
})

describe('Robin messages with files', () => {
  it('keeps a question’s own files, at most four, and drops any other file', () => {
    const [cleaned] = cleanAssistantMessages([
      user('u', [
        { type: 'text', text: 'Read these' },
        pdf(1),
        { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA' },
        { type: 'file', mediaType: 'image/png', url: 'https://x.test/a.png' },
        pdf(2),
        pdf(3),
        pdf(4),
        pdf(5)
      ])
    ])
    assert.deepEqual(
      cleaned!.parts.map(p => (p.type === 'file' ? p.filename : p.type)),
      ['text', 'report-1.pdf', 'report-2.pdf', 'report-3.pdf', 'report-4.pdf']
    )
    // A question that is only a file is still a question.
    assert.equal(cleanAssistantMessages([user('u', [pdf()])]).length, 1)
  })

  it('reads the newest questions’ files for the model, and notes the rest', async () => {
    const asked: string[] = []
    const load: ChatFileLoader = async id => {
      asked.push(id)
      return id.endsWith('3.pdf')
        ? { ok: false, error: 'The file was not found.' }
        : { ok: true, mediaType: 'application/pdf', data: 'QUJD' }
    }
    const chat = [
      user('u1', [pdf(1)]),
      answer('a1'),
      user('u2', [pdf(2), pdf(3)]),
      answer('a2'),
      user('u3', [{ type: 'text', text: 'and?' }])
    ]
    const before = structuredClone(chat)
    const shown = await withChatFiles(chat, load, { turns: 2, maxChars: 1_000 })
    assert.deepEqual(chat, before, 'the saved messages are not changed')
    assert.deepEqual(asked.sort(), [`${ID.slice(0, -1)}2.pdf`, `${ID.slice(0, -1)}3.pdf`])
    const text = (m: number, p: number) =>
      (shown[m]!.parts[p] as { text?: string }).text ?? ''
    assert.match(text(0, 0), /attached the file "report-1\.pdf" earlier/)
    assert.deepEqual(shown[2]!.parts[0], {
      type: 'file',
      mediaType: 'application/pdf',
      filename: 'report-2.pdf',
      url: 'data:application/pdf;base64,QUJD'
    })
    assert.match(text(2, 1), /could not be read: The file was not found\./)
  })

  it('shows the newest files first while they fit', async () => {
    const load: ChatFileLoader = async () => ({
      ok: true,
      mediaType: 'application/pdf',
      data: 'x'.repeat(600)
    })
    const shown = await withChatFiles(
      [user('u1', [pdf(1)]), answer('a1'), user('u2', [pdf(2)])],
      load,
      { turns: 3, maxChars: 1_000 }
    )
    assert.equal(shown[2]!.parts[0]!.type, 'file')
    assert.equal(shown[0]!.parts[0]!.type, 'text', 'the older one did not fit')
  })

  it('opens saved files again, titles a file-only chat, and notes files in the summary', () => {
    assert.deepEqual(
      readableParts([
        pdf(),
        { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA' }
      ]).map(p => p.type),
      ['file']
    )
    assert.equal(chatTitle([user('u', [pdf()])]), 'report-1.pdf')
    assert.match(
      transcriptOf([user('u', [{ type: 'text', text: 'See this' }, pdf()])]),
      /User: See this\nUser: \[attached the file "report-1\.pdf"\]/
    )
  })
})

describe('Robin PDF check', () => {
  const pdfWith = async (pages: number) => {
    const doc = await PDFDocument.create()
    for (let i = 0; i < pages; i++) doc.addPage()
    return doc.save()
  }

  it('reads a PDF within the page limit, and refuses a longer one or a fake', async () => {
    assert.equal(await pdfProblem(await pdfWith(2)), null)
    assert.match(
      String(await pdfProblem(await pdfWith(CHAT_FILE_LIMITS.maxPdfPages + 1))),
      /101 pages/
    )
    assert.equal(
      await pdfProblem(new TextEncoder().encode('<html>not a pdf</html>')),
      'The file is not a PDF.'
    )
    // One pdf-lib cannot parse goes to the model, which may still read it.
    assert.equal(await pdfProblem(new TextEncoder().encode('%PDF-1.7 broken')), null)
  })
})

describe('Robin ideas from a file', () => {
  const sheet: GuardFile = {
    label: 'F1',
    name: 'service-sheet.pdf',
    kind: 'pdf',
    pages: [
      'Brand Sprint: a 10-day identity refresh. Price: 4,800 GBP fixed.',
      'Case study: Harbour Coffee grew online orders by 37% in 90 days.'
    ]
  }
  const chart: GuardFile = {
    label: 'F2',
    name: 'chart.png',
    kind: 'image',
    pages: null
  }
  const idea = (over: Partial<FileIdeaOutput>): FileIdeaOutput => ({
    title: 'What a brand sprint costs',
    thesis: 'A fixed price makes the decision easy',
    angle: '',
    perspectiveAngle: 'practitioner_lesson',
    hookConcept: 'Open on the price',
    coreArgument: '',
    audienceTakeaway: '',
    whyNow: '',
    goal: 'none',
    postType: 'single',
    visualIdea: '',
    facts: [],
    ...over
  })
  const clean = (output: Partial<FileIdeasOutput>, files = [sheet, chart]) =>
    cleanFileIdeas(
      { files: [], ideas: [], ...output },
      { files, goals: [], count: 3, carouselPossible: false, authorText: '' }
    )

  it('keeps a fact only when its quote is in the PDF, on the page it is on', () => {
    const { ideas, dropped } = clean({
      ideas: [
        idea({
          facts: [
            { file: 'F1', claim: 'Harbour Coffee grew orders 37%', quote: 'grew online orders by 37% in 90 days', page: 1 },
            { file: 'F1', claim: 'It costs £4,800', quote: 'Price: 4,800 GBP fixed', page: null },
            { file: 'F1', claim: 'Made up', quote: 'a quote that is nowhere in the file', page: 1 }
          ]
        }),
        idea({ title: 'Nothing real', facts: [{ file: 'F1', claim: 'x', quote: 'not in the file at all', page: 2 }] })
      ]
    })
    assert.equal(dropped, 1)
    assert.equal(ideas.length, 1)
    const facts = ideas[0]!.supportingEvidence
    assert.deepEqual(
      facts.map(f => f.file),
      [
        { name: 'service-sheet.pdf', page: 2, own: true, checked: true },
        { name: 'service-sheet.pdf', page: 1, own: true, checked: true }
      ]
    )
  })

  it('keeps facts read from an image, marked unchecked', () => {
    const { ideas } = clean({
      ideas: [idea({ title: 'Followers', facts: [{ file: 'F2', claim: 'May had 3400', quote: 'May 3400', page: null }] })]
    })
    assert.deepEqual(ideas[0]!.supportingEvidence[0]!.file, {
      name: 'chart.png',
      own: true,
      checked: false
    })
  })

  it('drops an idea with a figure from nowhere, and a fact whose figure is not in its quote', () => {
    const fact = { file: 'F1', claim: 'Orders grew 37%', quote: 'grew online orders by 37% in 90 days', page: 2 }
    const { ideas, dropped } = clean({
      ideas: [
        idea({ thesis: 'Orders grew 45% after the sprint', facts: [fact] }),
        idea({ facts: [{ ...fact, claim: 'Orders grew 52%' }] })
      ]
    })
    assert.equal(ideas.length, 0)
    assert.equal(dropped, 2)
  })

  it('cites someone else’s file by its title, and notes whose it is for the writer', () => {
    const { ideas } = clean({
      files: [{ file: 'F1', own: false, title: 'Retail Report 2027, Acme Research' }],
      ideas: [idea({ facts: [{ file: 'F1', claim: 'Orders grew 37%', quote: 'grew online orders by 37%', page: 2 }] })]
    })
    const fact = ideas[0]!.supportingEvidence[0]!
    assert.equal(fact.sourceTitle, 'Retail Report 2027, Acme Research')
    assert.equal(fact.file?.own, false)
    assert.match(renderIdeaEvidence([fact]), /cite it by its source title/)
    assert.match(
      renderIdeaEvidence([{ ...fact, file: { ...fact.file!, own: true } }]),
      /state it as their own fact/
    )
  })

  it('reads only files attached in the chat, by name, or the newest message’s', () => {
    const one = chatFileOf(pdf(1))!
    const two = chatFileOf(pdf(2))!
    const access = { files: [two, one], newest: [two], read: async () => ({ ok: false as const, error: 'x' }) }
    assert.deepEqual(chooseChatFiles(access, undefined), [two])
    assert.deepEqual(chooseChatFiles(access, ['REPORT-1.pdf']), [one])
    assert.match(String((chooseChatFiles(access, ['secret.pdf']) as { error: string }).error), /No file named "secret.pdf"/)
    assert.ok('error' in chooseChatFiles({ ...access, files: [], newest: [] }, undefined))
  })
})
