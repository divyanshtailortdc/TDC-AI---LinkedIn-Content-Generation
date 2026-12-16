import type { AccountType } from '../identity-profile'
import type { SkillContentType } from './types'

/**
 * Ready-made skills: expertise for a field or a readership that few people
 * write down themselves, mostly what may be claimed. Nothing here is used
 * until the user adds it from the Skills page; it is then an ordinary skill
 * of the identity's, which they can change or delete.
 *
 * `suggestWhen` only marks a template as suggested for an identity whose
 * industry or audience names one of its words (suggestedTemplates); it never
 * turns one on by itself.
 *
 * Writing one:
 * - Rules only: what to do and not do, specific to the field. The prompts
 *   already hold the truth rules, voice and platform rules; never restate or
 *   contradict them, and never ask for a disclaimer on every post (an X post
 *   has 280 characters).
 * - Keep it under about 1,100 characters, images under 400: every skill in
 *   use is sent with each call it applies to (SKILL_BUDGET).
 * - The slug is saved on the skills added from it: never rename one.
 */

export type SkillTemplate = {
  slug: string
  name: string
  /** One line: what it does. */
  description: string
  /** Who it is suggested for; any one condition given is enough. */
  suggestWhen: {
    accountTypes?: AccountType[]
    /** Words looked for in the identity's industry (its headline when blank). */
    industries?: string[]
    /** Words looked for in who the identity writes for. */
    audiences?: string[]
  }
  /** For written content. */
  instructions: string
  /** Which written content; absent means all of it. */
  contentTypes?: SkillContentType[]
  /** For images: added as a second skill, for images only. */
  imageInstructions?: string
}

export const SKILL_TEMPLATES: SkillTemplate[] = [
  {
    slug: 'health-and-medical',
    name: 'Health and medical claims',
    description:
      'Keeps health, medical, pharma and wellness content within what can be claimed, and away from advice for a reader’s own condition.',
    suggestWhen: {
      industries: [
        'health',
        'healthcare',
        'health care',
        'healthtech',
        'medical',
        'medicine',
        'medtech',
        'clinic',
        'hospital',
        'pharma',
        'pharmaceutical',
        'pharmacy',
        'biotech',
        'life sciences',
        'diagnostics',
        'dental',
        'dentistry',
        'physiotherapy',
        'therapy',
        'mental health',
        'wellness',
        'nutrition',
        'supplement',
        'nutraceutical'
      ]
    },
    instructions: `- Never say a product, treatment or service cures, prevents, treats or guarantees a health outcome unless the author's details make that exact claim. Say what it is, who it is for and what to expect.
- Inform, never diagnose: no advice on a reader's own symptoms, dose or treatment. When a piece discusses symptoms or treatment choices, point the reader to a doctor or another qualified professional.
- No patient or client stories, names or details that could identify someone, unless the author's details give them.
- Never promote a prescription medicine to the public, or mention a use it is not approved for.
- No fear and no shame: no statistics used to alarm, no "before and after" promises, nothing that shames a body or its weight.
- When citing a study, say who or what it studied; one study is not proof.`,
    imageInstructions: `- No identifiable patients, and nothing graphic: no blood, needles, wounds or surgery close-ups.
- No before-and-after bodies, scales or measuring tapes.
- Prefer people in everyday life, moments of care, calm care settings, or the product or place itself.`
  },
  {
    slug: 'financial-services',
    name: 'Financial promotions',
    description:
      'Keeps banking, lending, insurance, investing and crypto content fair and balanced, with no promised returns.',
    suggestWhen: {
      industries: [
        'finance',
        'financial',
        'fintech',
        // Not "bank": a food bank or a blood bank is not one.
        'banking',
        'insurance',
        'insurtech',
        'investment',
        'investing',
        'wealth',
        'wealth management',
        'asset management',
        'mutual fund',
        'stock broking',
        'stockbroking',
        'brokerage',
        'forex',
        'lending',
        'loan',
        'mortgage',
        'credit',
        'nbfc',
        'pension',
        'crypto',
        'cryptocurrency'
      ]
    },
    instructions: `- Never promise or imply returns, gains, savings, approval or a guaranteed outcome unless the author's details state it, and never call an investment safe, risk-free or guaranteed.
- When a piece mentions investing or returns, say plainly that value can fall as well as rise and that past performance does not predict future results.
- Rates, fees, charges and terms only as the author's details state them, with their conditions; never a headline rate alone.
- A view on markets is the author's view, not advice: never tell the reader to buy, sell, borrow, switch or invest.
- No urgency or fear of missing out ("act now before rates rise", "don't miss the rally").
- Put a benefit's main cost or risk in the same piece as the benefit.
- Crypto: name its volatility and risk; never present it as a safe store of value.`,
    imageInstructions: `- No piles of cash or gold, luxury lifestyles or soaring charts that suggest easy gains.
- No chart, figure or rate the post does not state.`
  },
  {
    slug: 'legal-services',
    name: 'Legal services',
    description:
      'Keeps law firm and legal content to general information, with no promised outcomes and client confidentiality kept.',
    suggestWhen: {
      industries: [
        'law',
        'legal',
        'legal services',
        'legaltech',
        'law firm',
        'lawyer',
        'attorney',
        'solicitor',
        'barrister',
        'advocate',
        'notary',
        'paralegal'
      ]
    },
    instructions: `- General information, never legal advice: do not tell a reader what to do in their own matter; invite them to speak to a lawyer about their situation.
- Say which country or state a rule applies in; never present one jurisdiction's law as universal.
- Never promise or imply an outcome, success rate or fee unless the author's details state it; past results do not guarantee future ones.
- Client confidentiality: no client names, matters or details unless the author's details say they are public.
- Do not call the author or firm a specialist, an expert or the best unless their details do; those titles are regulated in many places.
- Comment on a live case only from public facts, and never state an allegation as fact.`,
    imageInstructions: `- Nothing that could be read as a real client, case, court order or document.`
  },
  {
    slug: 'real-estate',
    name: 'Real estate and fair housing',
    description:
      'Describes properties, not the people who should live in them, and keeps prices and returns to what is stated.',
    suggestWhen: {
      industries: [
        'real estate',
        'realty',
        'realtor',
        'estate agent',
        'estate agency',
        'letting agent',
        'proptech',
        'housing',
        'homebuilder',
        'home builder',
        'property developer',
        'property development',
        'property management',
        'residential property',
        'commercial property'
      ]
    },
    instructions: `- Describe the property, its features and its surroundings, never the people who should or do live there: no "perfect for young families", "ideal for professionals" or "safe neighbourhood", and nothing about religion, race, nationality, age, disability or family status.
- Prices, sizes, availability, rents, yields and possession dates only as the author's details state them; never predict prices or promise appreciation or rental income.
- Describe amenities by fact and distance ("10 minutes' walk to the station"), not by judgement ("exclusive", "prime", "the best schools").
- Market commentary is the author's view, not a reason to buy now: no urgency such as "prices will never be this low again".`,
    imageInstructions: `- Show the space, its architecture and interiors; people only in a way that never suggests who the home is for.
- Never show a view, amenity or finish the post does not describe as if it were the property.`
  },
  {
    slug: 'food-and-hospitality',
    name: 'Food and hospitality',
    description:
      'For restaurants, cafés, hotels and food brands: sells the experience through real specifics, with no invented offers or diet claims.',
    suggestWhen: {
      industries: [
        'restaurant',
        'cafe',
        'café',
        'coffee',
        'bakery',
        'patisserie',
        'dessert',
        'food',
        'food and beverage',
        'f&b',
        'qsr',
        'catering',
        'cloud kitchen',
        'dining',
        'hospitality',
        'hotel',
        'resort',
        'pub',
        'brewery'
      ]
    },
    instructions: `- Sell the experience through specifics the author's details give: the dish, an ingredient, how it is made, the room, the people behind it. Never "delicious", "mouth-watering" or "to die for" in place of a detail.
- Diet and health words (healthy, guilt-free, organic, gluten-free, vegan, sugar-free, keto) only when the author's details say them about that item.
- Prices, offers, opening times, locations and availability only as stated; never invent a discount, a limited-time deal or a menu item.
- Name producers, suppliers or staff only as the details name them.`,
    imageInstructions: `- Make the food, drink or place the hero, in natural light, looking like something this place really serves; never a dish, cuisine or drink the post and details do not mention.
- No alcohol in the hands of anyone who looks under 25.`
  },
  {
    slug: 'age-restricted-products',
    name: 'Alcohol, gambling and other age-restricted products',
    description:
      'Keeps alcohol, betting, tobacco, vaping and cannabis content for adults, responsible and free of success or health claims.',
    suggestWhen: {
      industries: [
        'alcohol',
        'alcoholic beverages',
        'liquor',
        'spirits',
        'wine',
        'winery',
        'beer',
        'brewery',
        'distillery',
        'gambling',
        'betting',
        'casino',
        'igaming',
        'sportsbook',
        'lottery',
        'tobacco',
        'vape',
        'vaping',
        'e-cigarette',
        'cannabis',
        'cbd'
      ]
    },
    instructions: `- Write for adults only: nothing that appeals mainly to under-18s (cartoon characters, school settings, youth slang, games for children), and never suggest the product is for them.
- Never link the product to social, sexual, sporting or professional success, to courage, or to escaping stress, problems or money worries.
- Never encourage excess, speed, or use before driving, working or exercising.
- Gambling: no promised or "easy" wins, no odds or offers beyond what the author's details state, and never present betting as a way to make money. When a piece promotes play, add one line about playing responsibly.
- No health claims, including "natural", "relaxing" or "healthier than".`,
    imageInstructions: `- Everyone shown looks clearly over 25; no one drinking, smoking or betting while driving, working or somewhere risky.
- No glamorised excess: overflowing glasses, piles of chips or cash, or anyone who looks drunk.`
  },
  {
    slug: 'education-and-training',
    name: 'Education and training',
    description:
      'For schools, courses, coaching and edtech: teaches something useful and never guarantees grades, jobs or income.',
    suggestWhen: {
      industries: [
        'education',
        'edtech',
        'school',
        'university',
        'college',
        'academy',
        'training',
        'e-learning',
        'elearning',
        'online courses',
        'tutoring',
        'coaching',
        'test prep',
        'bootcamp',
        'learning and development'
      ]
    },
    instructions: `- Never guarantee results (grades, admissions, certification, jobs, salaries, income or placement rates) unless the author's details state the figure and what it is based on.
- No names or stories that identify a student or learner, and never a minor, unless the author's details give them.
- Teach something: one clear explanation, method or example a learner can use today is worth more than a promotion.
- No pressure or fear: no "last chance to save your career" or "your child will fall behind".
- Write at the learner's level, and explain any term a beginner would not know.`,
    imageInstructions: `- No identifiable children; show learners from behind, in groups, or as hands and work.
- No certificates, institution logos or job offers the post does not mention.`
  },
  {
    slug: 'recruitment-and-hiring',
    name: 'Recruitment and hiring',
    description:
      'For recruiters, staffing and HR: inclusive role descriptions, no candidate details, and no promised placements.',
    suggestWhen: {
      industries: [
        'recruitment',
        'recruiting',
        'recruiter',
        'staffing',
        'talent acquisition',
        'executive search',
        'headhunting',
        'hr',
        'human resources',
        'hr tech',
        'hrtech'
      ]
    },
    instructions: `- Inclusive language in any role or candidate description: no age, gender, nationality or health cues such as "young", "digital native", "recent graduates only", "he", "native speaker", "rockstar" or "ninja".
- Describe the work, the team and how people grow before the perks; pay, location, benefits and openings only as the author's details state them.
- No candidate or client names, CVs or stories unless the details give them, and no placement rates or time-to-hire figures beyond the evidence.
- Advice for job seekers is general guidance, never a promise that it will get them hired.`,
    imageInstructions: `- Show a varied team at real work; no stock handshakes, thumbs-up suits or one look repeated across every person.`
  },
  {
    slug: 'nonprofits-and-charities',
    name: 'Nonprofits and charities',
    description:
      'Tells people’s stories with dignity and consent, and keeps impact figures and donation asks to what is stated.',
    suggestWhen: {
      industries: [
        'nonprofit',
        'non-profit',
        'not-for-profit',
        'charity',
        'charitable',
        'ngo',
        'social enterprise',
        'philanthropy'
      ]
    },
    instructions: `- Show the people served with dignity, as agents of their own change, never as helpless; no names, faces or details of beneficiaries unless the author's details give them.
- Impact figures (people reached, funds raised, results) only as the author's details or the evidence state them, with their period.
- Make an ask concrete: what a donation or an hour of volunteering does and where it goes, only as the details say.
- No guilt, shame or shock to drive giving.
- Thank partners, volunteers and donors only by the names the details give.`,
    imageInstructions: `- No suffering used for shock and no identifiable beneficiaries, especially children; show people with dignity, active, in their own setting.`
  },
  {
    slug: 'children-and-families',
    name: 'Content for children and families',
    description:
      'For audiences of parents and families: speaks to the adult, protects children’s identities and never sells through fear.',
    suggestWhen: {
      audiences: [
        'parent',
        'mom',
        'mum',
        'dad',
        'kid',
        'child',
        'children',
        'toddler',
        'baby',
        'babies',
        'teen',
        'teenager',
        'minors',
        'young people',
        'families'
      ]
    },
    instructions: `- Speak to the parent or carer, never directly to a child, and never urge children to ask for a product.
- No children's names, faces, schools or details that could identify a child, unless the author's details give them.
- Never use fear about a child's safety, health or development to sell; reassure with facts from the evidence.
- Claims about safety, age suitability or developmental benefit only as the author's details state them.
- Keep words and examples suitable for a family audience.`,
    imageInstructions: `- No identifiable children: show them from behind, at a distance, as hands, or not at all.
- Nothing unsafe near a child (open water, sharp objects, unguarded heights) unless the post is about avoiding it.`
  },
  {
    slug: 'technical-readers',
    name: 'Writing for technical readers',
    description:
      'For audiences of developers and engineers: precise, specific and honest about trade-offs, with no marketing language.',
    suggestWhen: {
      audiences: [
        'developer',
        'engineer',
        'engineering',
        'software engineer',
        'programmer',
        'devops',
        'sre',
        'data scientist',
        'data engineer',
        'cto',
        'it team',
        'it leaders'
      ]
    },
    instructions: `- Precision over persuasion: name the specific tool, version, limit or trade-off the evidence gives. No marketing words such as revolutionary, seamless, game-changing, cutting-edge, blazing fast or next-gen.
- A concrete detail (a number from the evidence, a step, the actual setting or error) beats an adjective. Never invent benchmarks, behaviour, integrations or compatibility.
- Say what something does not do and what it costs to adopt; technical readers distrust claims without a trade-off.
- Do not explain the basics of their own field; define only what lies outside it.
- Where it helps, show a real workflow before and after rather than listing benefits.`
  }
]
