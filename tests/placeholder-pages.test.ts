import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  looksLikeBotCheck,
  looksLikeMissingProfilePage,
  looksLikePlaceholderPage,
  scrapeWithDeps
} from '../src/lib/scraper'

const article = 'An ordinary paragraph of article text. '.repeat(40)

describe('looksLikePlaceholderPage', () => {
  it('rejects error, bot-check and sign-in titles', () => {
    for (const title of [
      '404',
      'Not Found',
      '404 Not Found',
      '404: Page not found',
      '404 - Page Not Found',
      'Page Not Found | Acme',
      'Acme Blog | Page not found',
      'Page not found – Acme Blog',
      'Error',
      'Error 404',
      '403 Forbidden',
      'Access Denied',
      'Just a moment...',
      'Attention Required! | Cloudflare',
      'Are you a robot?',
      'Sign in - Google Accounts',
      'Log in | Medium'
    ]) {
      assert.ok(looksLikePlaceholderPage(title, article), title)
    }
  })

  it('keeps articles whose titles start with one of those words', () => {
    for (const title of [
      'Error budgets: how SRE teams ship faster',
      '404 Media',
      'Forbidden patterns in API design',
      'Sign in with Apple: integration guide',
      'Log in with SSO — a setup guide',
      'Error handling in Go | Acme Blog',
      'Not found in translation',
      'Error: what our outage taught us about retries',
      'Forbidden – a novel by Jane Doe',
      ''
    ]) {
      assert.equal(looksLikePlaceholderPage(title, article), false, title)
    }
  })

  it('still catches a short 404 page by its body', () => {
    assert.ok(
      looksLikePlaceholderPage(
        'Acme',
        'Oops! 404. The page could not be found. Go home.'
      )
    )
    assert.equal(looksLikePlaceholderPage('Acme', article), false)
  })
})

describe('looksLikeBotCheck', () => {
  it('catches Cloudflare and similar bot checks', () => {
    // What Jina Reader returned for https://www.medicaleshop.com/ on 2026-12-10.
    assert.ok(
      looksLikeBotCheck(
        'Just a moment...',
        '## www.medicaleshop.com\n\n## Performing security verification\n\nThis website uses a security service to protect against malicious bots. This page is displayed while the website verifies you are not a bot.'
      )
    )
    assert.ok(looksLikeBotCheck('Attention Required! | Cloudflare', article))
    assert.ok(looksLikeBotCheck('Are you a robot?', article))
    assert.ok(
      looksLikeBotCheck(
        'www.example.com',
        'Checking if the site connection is secure. Enable JavaScript and cookies to continue.'
      )
    )
  })

  it('keeps ordinary pages, other error pages and articles about bot checks', () => {
    assert.equal(
      looksLikeBotCheck(
        'Medicaleshop : Homecare equipment and medical supplies Store',
        article
      ),
      false
    )
    assert.equal(looksLikeBotCheck('404 Not Found', 'Not found.'), false)
    assert.equal(
      looksLikeBotCheck(
        'Just a moment: why pausing before you post matters',
        article
      ),
      false
    )
    assert.equal(
      looksLikeBotCheck(
        'How Cloudflare bot checks work',
        `The page says it is performing security verification. ${article}`
      ),
      false
    )
  })
})

describe('looksLikeMissingProfilePage', () => {
  it('catches missing, not-found, and suspended social profile pages', () => {
    assert.ok(looksLikeMissingProfilePage('Page not found • Instagram', 'Instagram'))
    assert.ok(looksLikeMissingProfilePage('404 Not Found', ''))
    assert.ok(
      looksLikeMissingProfilePage(
        'Instagram',
        "Sorry, this page isn't available. The link you followed may be broken."
      )
    )
    assert.ok(
      looksLikeMissingProfilePage('Profile / X', "This account doesn't exist. Try searching for another.")
    )
    assert.ok(
      looksLikeMissingProfilePage('Account suspended | X', 'X suspends accounts which violate the X Rules.')
    )
  })

  it('keeps logged-out sign-in walls and normal profile bios', () => {
    assert.equal(
      looksLikeMissingProfilePage('Sign In | LinkedIn', 'Sign in to LinkedIn to view full profile.'),
      false
    )
    assert.equal(
      looksLikeMissingProfilePage('Login • Instagram', 'Log in to see photos and videos from friends.'),
      false
    )
    assert.equal(
      looksLikeMissingProfilePage('Ledgerly | LinkedIn', 'Bookkeeping and month-end close for D2C brands.'),
      false
    )
  })
})

describe('scrapeWithDeps', () => {
  it('falls back to direct fetch when Jina returns a placeholder page', async () => {
    const directPage = {
      title: 'Acme Product Guide',
      content: article,
      wordCount: 240
    }
    const page = await scrapeWithDeps('https://acme.example/guide', {
      readJina: async () => ({
        title: 'Just a moment...',
        content: 'Enable JavaScript and cookies to continue',
        wordCount: 35
      }),
      readDirect: async () => directPage
    })
    assert.deepStrictEqual(page, directPage)
  })

  it('uses Jina directly without calling direct fetch when Jina returns real content', async () => {
    let directCalled = false
    const jinaPage = {
      title: 'Acme Product Guide',
      content: article,
      wordCount: 240
    }
    const page = await scrapeWithDeps('https://acme.example/guide', {
      readJina: async () => jinaPage,
      readDirect: async () => {
        directCalled = true
        return null
      }
    })
    assert.strictEqual(directCalled, false)
    assert.deepStrictEqual(page, jinaPage)
  })

  it('throws when neither Jina nor direct fetch extracts content', async () => {
    await assert.rejects(
      () =>
        scrapeWithDeps('https://acme.example/empty', {
          readJina: async () => null,
          readDirect: async () => null
        }),
      /Unable to extract content from this URL/
    )
  })
})
