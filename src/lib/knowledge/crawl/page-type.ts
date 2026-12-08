import type { PageType } from '../types'

/**
 * What a page is, from its address and its JSON-LD types, at no cost. Used
 * for discovery priorities, for leaving low-value pages out of search and AI
 * summaries, and for the filters in knowledge search.
 */

const PATH_TYPES: Array<[RegExp, PageType]> = [
  [/^(pricing|prices?|plans?|plans-and-pricing|subscriptions?)$/, 'pricing'],
  [/^(faqs?|frequently-asked-questions)$/, 'faq'],
  [
    /^(case-stud(y|ies)|customers?|customer-stories|success-stor(y|ies)|clients?|testimonials?|references?|our-work|portfolio|showcase)$/,
    'case_study'
  ],
  [
    /^(careers?|jobs?|join-us|work-with-us|hiring|vacancies|openings)$/,
    'careers'
  ],
  [
    /^(privacy(-policy)?|terms(-of-(service|use))?|terms-and-conditions|legal|cookies?(-policy)?|gdpr|imprint|impressum|disclaimer|refund(-policy)?|accessibility|dpa|sla|security-policy|compliance)$/,
    'legal'
  ],
  [
    /^(contact(-us)?|get-in-touch|book-a-demo|request-a-demo|demo|talk-to-sales|locations?|offices?)$/,
    'contact'
  ],
  [
    /^(about(-us)?|company|team|our-team|our-story|who-we-are|leadership|mission|values|history|management|founders?|investors?)$/,
    'about'
  ],
  [
    /^(blogs?|news|newsroom|insights?|articles?|posts?|press(-releases?)?|stories|updates|changelog|releases?|events?|webinars?|podcasts?|media)$/,
    'blog'
  ],
  [
    /^(docs?|documentation|help(-center)?|support|guides?|kb|knowledge(-base)?|developers?|api|manuals?|tutorials?|learn|academy|resources?|whitepapers?|ebooks?)$/,
    'docs'
  ],
  [
    /^(products?|services?|solutions?|features?|platform|integrations?|industries|industry|use-cases?|apps?|offerings?|modules?|capabilities|technology|what-we-do|how-it-works|tour|marketplace|shop|store|collections?)$/,
    'product'
  ]
]

const LANGUAGES = new Set(
  'en de fr es it nl pt ja zh ko ru sv da no nb fi pl tr ar hi id th vi cs he el hu ro uk ms'.split(
    ' '
  )
)

/** "en", "de-de", "pt_br": a language or locale, not a page. */
function isLanguagePrefix(part: string): boolean {
  const m = /^([a-z]{2})(?:[-_][a-z]{2})?$/.exec(part)
  return m !== null && LANGUAGES.has(m[1]!)
}

/** A page type from the address alone: the first path part that says what the page is. */
export function pageTypeFromUrl(url: string): PageType {
  let parts: string[]
  try {
    parts = new URL(url).pathname
      .split('/')
      .filter(Boolean)
      .map(part =>
        decodeURIComponent(part)
          .toLowerCase()
          .replace(/\.(html?|php|aspx?)$/, '')
      )
  } catch {
    return 'other'
  }
  // A language prefix ("/en/", "/de-de/") says nothing about the page.
  if (parts.length > 0 && isLanguagePrefix(parts[0]!)) parts = parts.slice(1)
  if (parts.length === 0) return 'home'
  for (const part of parts.slice(0, 3)) {
    for (const [pattern, type] of PATH_TYPES) {
      if (pattern.test(part)) return type
    }
  }
  return 'other'
}

const LD_TYPES: Array<[RegExp, PageType]> = [
  [/^FAQPage$/i, 'faq'],
  [
    /^(Product|ProductGroup|SoftwareApplication|Service|Offer|AggregateOffer)$/i,
    'product'
  ],
  [
    /^(Article|BlogPosting|NewsArticle|TechArticle|Report|PressRelease|Event)$/i,
    'blog'
  ],
  [/^AboutPage$/i, 'about'],
  [/^ContactPage$/i, 'contact'],
  [/^JobPosting$/i, 'careers']
]

/**
 * The page's type: the address decides when it says something, the JSON-LD
 * when it does not ("/acme-cloud" with a Product node is a product page).
 */
export function detectPageType(
  url: string,
  jsonLdTypes: string[] = []
): PageType {
  const fromUrl = pageTypeFromUrl(url)
  if (fromUrl !== 'other') return fromUrl
  for (const [pattern, type] of LD_TYPES) {
    if (jsonLdTypes.some(t => pattern.test(t))) return type
  }
  return 'other'
}
