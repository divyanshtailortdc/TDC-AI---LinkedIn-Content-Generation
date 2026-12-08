import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  chunkHash,
  chunkPage,
  embeddingInput,
  estimateTokens,
  HEADING_SEPARATOR
} from '../src/lib/knowledge/index/chunk'

const sentence = (n: number) =>
  `Sentence ${n} explains one specific fact about the product and why it matters to buyers.`
const paragraph = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => sentence(from + i)).join(' ')

describe('chunking a page by its headings', () => {
  it('records each chunk’s heading path and leaves an H1 repeating the title out of it', () => {
    const md = [
      '# Acme CRM',
      paragraph(1, 6),
      '## Pricing',
      paragraph(10, 6),
      '### Enterprise',
      paragraph(20, 6)
    ].join('\n\n')
    const chunks = chunkPage(md, { title: 'Acme CRM' })
    assert.deepStrictEqual(
      chunks.map(c => c.headingPath),
      [null, 'Pricing', 'Pricing › Enterprise']
    )
    assert.ok(chunks.every(c => c.kind === 'section'))
  })

  it('keeps an H1 that differs from the title in the path', () => {
    const chunks = chunkPage(`# Customers\n\n${paragraph(1, 6)}`, {
      title: 'Acme'
    })
    assert.strictEqual(chunks[0]!.headingPath, 'Customers')
  })

  it('takes an H1 matching the title without the site name as the title', () => {
    const md = `# Pricing\n\n## Pro\n\n${paragraph(1, 6)}`
    assert.strictEqual(
      chunkPage(md, { title: 'Pricing | Acme' })[0]!.headingPath,
      'Pro'
    )
    assert.strictEqual(
      chunkPage(md, { title: 'Acme – Pricing' })[0]!.headingPath,
      'Pro'
    )
    assert.strictEqual(
      chunkPage(md, { title: 'Pricing plans' })[0]!.headingPath,
      `Pricing${HEADING_SEPARATOR}Pro`
    )
  })

  it('splits a long section near the target size with a short overlap, and never past the maximum', () => {
    const md = `## Story\n\n${Array.from({ length: 12 }, (_, i) => paragraph(i * 10, 4)).join('\n\n')}`
    const chunks = chunkPage(md)
    assert.ok(
      chunks.length >= 3,
      `expected several chunks, got ${chunks.length}`
    )
    for (const c of chunks) {
      assert.ok(c.tokenCount <= 450 + 60, `chunk of ${c.tokenCount} tokens`)
      assert.strictEqual(c.headingPath, 'Story')
    }
    // The second chunk starts with the end of the first one's last paragraph.
    const firstEnd = chunks[0]!.content.split(' ').slice(-6).join(' ')
    assert.ok(chunks[1]!.content.includes(firstEnd))
  })

  it('makes a question heading and its answer one FAQ chunk', () => {
    const md = [
      '## FAQ',
      '### Is there a free trial?',
      'Yes, every plan has a 14-day free trial with all features included.',
      '### Can I cancel at any time?',
      'Yes. Plans are billed monthly and can be cancelled from the billing page.'
    ].join('\n\n')
    const chunks = chunkPage(md)
    const faq = chunks.filter(c => c.kind === 'faq')
    assert.strictEqual(faq.length, 2)
    assert.strictEqual(faq[0]!.headingPath, 'FAQ › Is there a free trial?')
    assert.match(faq[0]!.content, /14-day free trial/)
  })

  it('keeps a table whole when it fits, and splits a long one by rows with the header repeated', () => {
    const small = chunkPage(
      '## Plans\n\n| Plan | Price |\n| --- | --- |\n| Team | $49 |\n| Business | $99 |'
    )
    assert.strictEqual(small.length, 1)
    assert.strictEqual(small[0]!.kind, 'table')
    assert.match(small[0]!.content, /\| Team \| \$49 \|/)

    const rows = Array.from(
      { length: 80 },
      (_, i) =>
        `| Feature number ${i} with a long description | Included in every plan |`
    )
    const big = chunkPage(
      `## Features\n\n| Feature | Plans |\n| --- | --- |\n${rows.join('\n')}`
    )
    assert.ok(big.length > 1)
    for (const c of big) {
      assert.ok(c.content.startsWith('| Feature | Plans |\n| --- | --- |'))
      assert.strictEqual(c.kind, 'table')
    }
  })

  it('never cuts a list item', () => {
    const items = Array.from(
      { length: 60 },
      (_, i) => `- Item ${i}: ${sentence(i)}`
    )
    const chunks = chunkPage(`## Benefits\n\n${items.join('\n')}`)
    assert.ok(chunks.length > 1)
    for (const c of chunks) {
      for (const line of c.content.split('\n'))
        assert.match(line, /^- Item \d+: Sentence \d+ .*buyers\.$/)
    }
  })

  it('joins a section too small to stand alone to the next one, keeping its heading in the text', () => {
    const md = [
      '## Overview',
      'Short intro.',
      '## Details',
      paragraph(1, 6)
    ].join('\n\n')
    const chunks = chunkPage(md)
    assert.strictEqual(chunks.length, 1)
    assert.strictEqual(chunks[0]!.headingPath, null)
    assert.match(chunks[0]!.content, /\*\*Overview\*\*\nShort intro\./)
    assert.match(chunks[0]!.content, /\*\*Details\*\*/)
  })

  it('splits plain text without headings by paragraphs', () => {
    const text = Array.from({ length: 8 }, (_, i) => paragraph(i * 10, 4)).join(
      '\n\n'
    )
    const chunks = chunkPage(text)
    assert.ok(chunks.length >= 2)
    assert.ok(chunks.every(c => c.headingPath === null))
  })

  it('returns nothing for empty text', () => {
    assert.deepStrictEqual(chunkPage('   \n\n  '), [])
  })
})

describe('chunk embedding input and hash', () => {
  it('puts the title and heading path above the text', () => {
    assert.strictEqual(
      embeddingInput('Acme', {
        headingPath: 'Pricing › Enterprise',
        content: 'Text.'
      }),
      'Acme › Pricing › Enterprise\n\nText.'
    )
    assert.strictEqual(
      embeddingInput('Acme', { headingPath: null, content: 'Text.' }),
      'Acme\n\nText.'
    )
  })

  it('hashes the same input the same way', () => {
    assert.strictEqual(chunkHash('a'), chunkHash('a'))
    assert.notStrictEqual(chunkHash('a'), chunkHash('b'))
    assert.strictEqual(chunkHash('a').length, 64)
  })

  it('estimates about four characters a token', () => {
    assert.strictEqual(estimateTokens('abcdefgh'), 2)
  })
})
