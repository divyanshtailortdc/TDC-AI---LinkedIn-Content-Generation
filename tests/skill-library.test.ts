import assert from 'node:assert'
import { describe, it } from 'node:test'
import type { GenerationContext } from '../src/lib/ai/context-blocks'
import { buildBlogInstructions } from '../src/lib/ai/skills/blog-drafting/prompt'
import { buildSlidesInstructions } from '../src/lib/ai/skills/carousel-slides/prompt'
import * as ideationPrompt from '../src/lib/ai/skills/ideation/prompt'
import {
  buildPrompt as buildMediaPostPrompt,
  buildInstructions as buildMediaPostInstructions
} from '../src/lib/ai/skills/media-post/prompt'
import * as draftingPrompt from '../src/lib/ai/skills/post-drafting/prompt'
import { buildFormatPrompt } from '../src/lib/ai/skills/variant-drafting/prompt'
import { buildMediaBriefContext } from '../src/lib/media/brief-context'
import {
  cleanDisabledSkills,
  cleanIdentitySkills,
  findKeyword,
  IDENTITY_SKILL_LIMITS,
  matchSharedSkill,
  postContentTypes,
  renderSkillsBlock,
  resolveSkills,
  SHARED_SKILLS,
  SKILL_BUDGET,
  SKILLS_HEADING,
  skillProfileOf,
  skillsFor,
  type ActiveSkill,
  type IdentitySkill,
  type SharedSkill,
  type SkillProfile
} from '../src/lib/skill-library'
import { account, audience, goldenCases } from './fixtures/generation'

const profile = (overrides: Partial<SkillProfile> = {}): SkillProfile => ({
  accountType: 'company',
  industry: '',
  audience: '',
  ...overrides
})

const own = (overrides: Partial<IdentitySkill> = {}): IdentitySkill => ({
  id: 'own-1',
  name: 'House style',
  instructions: 'Always call it "the Northwind way".',
  platforms: [],
  contentTypes: ['post'],
  active: true,
  ...overrides
})

const sharedSkill = (slug: string) => SHARED_SKILLS.find(s => s.slug === slug)!

describe('findKeyword', () => {
  it('finds whole words and phrases, plurals included, ignoring case', () => {
    assert.strictEqual(findKeyword('Law firm', ['law']), 'law')
    assert.strictEqual(findKeyword('Lawn care', ['law']), null)
    assert.strictEqual(findKeyword('We help Developers ship', ['developer']), 'developer')
    assert.strictEqual(findKeyword('Real  Estate brokerage', ['real estate']), 'real estate')
    assert.strictEqual(findKeyword('Specialty Café chain', ['café']), 'café')
    assert.strictEqual(findKeyword('F&B and catering', ['f&b']), 'f&b')
    assert.strictEqual(findKeyword('Publishing', ['pub']), null)
    assert.strictEqual(findKeyword('', ['law']), null)
  })

  it('names the word the identity used first', () => {
    assert.strictEqual(findKeyword('Dental clinic', ['clinic', 'dental']), 'dental')
    assert.strictEqual(findKeyword('Real estate', ['real', 'real estate']), 'real estate')
  })
})

describe('matching shared skills to an identity', () => {
  it('matches on the industry, and says why', () => {
    const match = matchSharedSkill(
      sharedSkill('health-and-medical'),
      profile({ industry: 'Healthcare & clinics' })
    )
    assert.deepStrictEqual(match, {
      applies: true,
      reasons: ['Industry mentions "healthcare"']
    })
  })

  it('reads the headline only when no industry is saved', () => {
    const withHeadline = skillProfileOf({
      account: { industry: null, headline: 'Cardiologist and health educator' }
    })
    assert.ok(matchSharedSkill(sharedSkill('health-and-medical'), withHeadline).applies)
    const withIndustry = skillProfileOf({
      account: { industry: 'B2B SaaS', headline: 'ERP for hospitals' }
    })
    assert.ok(!matchSharedSkill(sharedSkill('health-and-medical'), withIndustry).applies)
  })

  it('matches on the audience, on any platform', () => {
    const p = skillProfileOf({
      account: { industry: 'Toys' },
      audiences: [audience('Busy parents of toddlers')]
    })
    assert.ok(matchSharedSkill(sharedSkill('children-and-families'), p).applies)
    const viaChannel = skillProfileOf({
      account: { industry: 'Cloud hosting' },
      channelAudiences: [undefined, 'Backend developers and SREs']
    })
    assert.ok(matchSharedSkill(sharedSkill('technical-readers'), viaChannel).applies)
  })

  it('needs every condition, and matches no one without a condition', () => {
    const brandHealth: SharedSkill = {
      ...sharedSkill('health-and-medical'),
      when: { accountTypes: ['company'], industries: ['health'] }
    }
    assert.ok(matchSharedSkill(brandHealth, profile({ industry: 'Health' })).applies)
    assert.ok(
      !matchSharedSkill(brandHealth, profile({ industry: 'Health', accountType: 'personal' }))
        .applies
    )
    const everyone: SharedSkill = { ...brandHealth, when: {} }
    assert.ok(!matchSharedSkill(everyone, profile({ industry: 'Health' })).applies)
  })

  it('leaves out fields whose words mean something else', () => {
    const ip = profile({ industry: 'Intellectual property law' })
    assert.ok(!matchSharedSkill(sharedSkill('real-estate'), ip).applies)
    assert.ok(matchSharedSkill(sharedSkill('legal-services'), ip).applies)
    const foodBank = profile({ industry: 'Food bank charity' })
    assert.ok(!matchSharedSkill(sharedSkill('financial-services'), foodBank).applies)
  })
})

describe('the shared library', () => {
  it('has unique slugs, a condition on every skill, and stays small', () => {
    const slugs = SHARED_SKILLS.map(s => s.slug)
    assert.strictEqual(new Set(slugs).size, slugs.length)
    for (const skill of SHARED_SKILLS) {
      const { industries, audiences, accountTypes } = skill.when
      assert.ok(
        Boolean(industries?.length || audiences?.length || accountTypes?.length),
        `${skill.slug} has no condition`
      )
      assert.ok(skill.instructions.length <= 1100, `${skill.slug} instructions too long`)
      assert.ok(
        (skill.imageInstructions ?? '').length <= 400,
        `${skill.slug} image instructions too long`
      )
      assert.ok(skill.description.length <= 160, `${skill.slug} description too long`)
    }
  })

  it('matches none of the LinkedIn golden identities, so their prompts stay frozen', () => {
    for (const { name, ctx } of goldenCases()) {
      const skills = resolveSkills({
        profile: skillProfileOf({ account: ctx.account, audiences: ctx.audiences })
      })
      assert.deepStrictEqual(skills, [], `${name} matched a shared skill`)
    }
  })
})

describe('resolveSkills', () => {
  const p = profile({ industry: 'Dental clinic' })

  it('puts the identity’s own active skills first, then matched shared ones', () => {
    const skills = resolveSkills({
      profile: p,
      identitySkills: [own(), own({ id: 'off', active: false })]
    })
    assert.deepStrictEqual(
      skills.map(s => s.key),
      [
        'identity:own-1',
        'shared:health-and-medical',
        'shared:health-and-medical:image'
      ]
    )
    assert.deepStrictEqual(skills[2]!.contentTypes, ['image'])
    assert.ok(!skills[1]!.contentTypes.includes('image'))
  })

  it('leaves out a shared skill the identity switched off', () => {
    const skills = resolveSkills({ profile: p, disabledShared: ['health-and-medical'] })
    assert.deepStrictEqual(skills, [])
  })
})

describe('skillsFor and renderSkillsBlock', () => {
  const skill = (key: string, overrides: Partial<ActiveSkill> = {}): ActiveSkill => ({
    key,
    name: key,
    source: 'identity',
    platforms: [],
    contentTypes: ['post'],
    instructions: 'Rule.',
    ...overrides
  })

  it('picks by kind of content and platform', () => {
    const skills = [
      skill('any-post'),
      skill('instagram-post', { platforms: ['instagram'] }),
      skill('carousel', { contentTypes: ['carousel'] }),
      skill('blog', { contentTypes: ['blog'] })
    ]
    const keys = (target: Parameters<typeof skillsFor>[1]) =>
      skillsFor(skills, target).map(s => s.key)
    assert.deepStrictEqual(keys({ contentTypes: ['post'], platforms: ['linkedin'] }), [
      'any-post'
    ])
    assert.deepStrictEqual(
      keys({ contentTypes: postContentTypes('carousel'), platforms: ['instagram'] }),
      ['any-post', 'instagram-post', 'carousel']
    )
    // A blog is on no platform: a skill for some platforms never reaches it.
    assert.deepStrictEqual(
      keys({ contentTypes: ['blog', 'post'], platforms: [] }),
      ['any-post', 'blog']
    )
  })

  it('keeps within the budget with whole skills, and fills the rest', () => {
    const big = 'x'.repeat(SKILL_BUDGET.chars - 100)
    const picked = skillsFor(
      [
        skill('first', { instructions: big }),
        skill('too-big', { instructions: 'y'.repeat(200) }),
        skill('small', { instructions: 'z' })
      ],
      { contentTypes: ['post'], platforms: ['x'] }
    )
    assert.deepStrictEqual(
      picked.map(s => s.key),
      ['first', 'small']
    )
    const many = Array.from({ length: SKILL_BUDGET.skills + 3 }, (_, i) => skill(`s${i}`))
    assert.strictEqual(
      skillsFor(many, { contentTypes: ['post'], platforms: ['x'] }).length,
      SKILL_BUDGET.skills
    )
  })

  it('renders nothing when no skill applies', () => {
    assert.strictEqual(renderSkillsBlock(undefined, { contentTypes: ['post'], platforms: [] }), '')
    assert.strictEqual(
      renderSkillsBlock([skill('blog', { contentTypes: ['blog'] })], {
        contentTypes: ['post'],
        platforms: ['linkedin']
      }),
      ''
    )
  })

  it('says which platforms a skill is for when the call covers more', () => {
    const text = renderSkillsBlock(
      [skill('Reels rules', { platforms: ['instagram'], contentTypes: ['ideas'] })],
      { contentTypes: ['ideas'], platforms: ['linkedin', 'instagram'] }
    )
    assert.strictEqual(text, `${SKILLS_HEADING}\nReels rules (for Instagram only):\nRule.`)
  })
})

describe('reading saved identity skills', () => {
  it('keeps valid skills and drops the rest', () => {
    const skills = cleanIdentitySkills([
      own(),
      own(), // a repeated id
      { ...own({ id: 'b' }), platforms: ['instagram', 'myspace'], contentTypes: ['post', 'fax'] },
      { ...own({ id: 'c' }), contentTypes: [] },
      { id: 'd', name: ' ', instructions: 'x', platforms: [], contentTypes: ['post'] },
      { ...own({ id: 'e' }), name: 'n'.repeat(500), active: undefined },
      'garbage',
      null
    ])
    assert.deepStrictEqual(
      skills.map(s => s.id),
      ['own-1', 'b', 'e']
    )
    assert.deepStrictEqual(skills[1]!.platforms, ['instagram'])
    assert.deepStrictEqual(skills[1]!.contentTypes, ['post'])
    assert.strictEqual(skills[2]!.name.length, IDENTITY_SKILL_LIMITS.name)
    assert.strictEqual(skills[2]!.active, true)
    assert.deepStrictEqual(cleanIdentitySkills({ not: 'a list' }), [])
  })

  it('keeps only known shared slugs switched off', () => {
    assert.deepStrictEqual(
      cleanDisabledSkills(['real-estate', 'nope', 'real-estate', 4]),
      ['real-estate']
    )
  })
})

describe('skills in the generation prompts', () => {
  const { ctx: base, idea } = goldenCases()[0]!
  const healthCtx: GenerationContext = {
    ...base,
    skills: resolveSkills({
      profile: profile({ industry: 'Pharmaceutical distribution' }),
      identitySkills: [
        own({
          id: 'ig',
          name: 'Instagram sign-off',
          instructions: 'End every Instagram caption with "Stay well."',
          platforms: ['instagram'],
          contentTypes: ['post']
        }),
        own({
          id: 'slides',
          name: 'Slide rule',
          instructions: 'The last slide names the helpline.',
          contentTypes: ['carousel']
        })
      ]
    })
  }
  const HEALTH = 'Health and medical claims:'

  it('adds them to LinkedIn drafting, carousel rules only for a carousel', () => {
    const plain = draftingPrompt.buildPrompt(healthCtx, idea)
    assert.ok(plain.includes(SKILLS_HEADING))
    assert.ok(plain.includes(HEALTH))
    assert.ok(!plain.includes('Slide rule'))
    assert.ok(!plain.includes('Instagram sign-off'))
    assert.ok(plain.indexOf(SKILLS_HEADING) < plain.indexOf('Produce:'))
    assert.ok(draftingPrompt.buildPrompt(healthCtx, idea, 'carousel').includes('Slide rule'))
    // The cached instructions stay as they were.
    assert.strictEqual(
      draftingPrompt.buildInstructions(healthCtx),
      draftingPrompt.buildInstructions(base)
    )
  })

  it('adds them to ideation, scoped to the run’s platforms', () => {
    const text = ideationPrompt.buildInstructions(healthCtx)
    assert.ok(text.includes(HEALTH))
    assert.ok(!text.includes('Slide rule'))
    assert.ok(text.indexOf(SKILLS_HEADING) < text.indexOf('RULES THAT OVERRIDE'))
  })

  it('adds a platform’s own skills to its formats', () => {
    const ig = buildFormatPrompt(healthCtx, 'instagram.caption')
    assert.ok(ig.includes('Instagram sign-off'))
    assert.ok(ig.includes(HEALTH))
    const x = buildFormatPrompt(healthCtx, 'x.post')
    assert.ok(!x.includes('Instagram sign-off'))
    assert.ok(x.includes(HEALTH))
  })

  it('adds them to slides, blogs, media posts and image briefs', () => {
    assert.ok(buildSlidesInstructions(healthCtx, 'photorealistic').includes('Slide rule'))
    const blog = buildBlogInstructions(healthCtx, 'blog', {
      topic: 'Cold chain basics',
      primaryKeyword: 'cold chain',
      secondaryKeywords: [],
      length: 'medium',
      style: 'how_to',
      audience: { audienceId: null, note: '' },
      research: true,
      knowledge: true,
      faq: true,
      instructions: '',
      caseDetails: ''
    })
    assert.ok(blog.includes(HEALTH))
    assert.ok(!blog.includes('Instagram sign-off'))

    const media = buildMediaPostPrompt(healthCtx, {
      media: { kind: 'image', width: 1080, height: 1080 },
      targets: [
        { platform: 'linkedin', formatId: 'linkedin.post' },
        { platform: 'instagram', formatId: 'instagram.caption' }
      ],
      notes: ''
    })
    assert.strictEqual(media.split(HEALTH).length - 1, 1, 'shared skills once per request')
    assert.ok(media.includes('Instagram sign-off (for Instagram only)'))
    assert.strictEqual(buildMediaPostInstructions(healthCtx), buildMediaPostInstructions(base))

    const brief = buildMediaBriefContext(healthCtx, null)
    assert.match(brief.imageSkills ?? '', /No identifiable patients/)
    assert.ok(!('imageSkills' in buildMediaBriefContext(base, null)))
  })

  it('leaves every prompt unchanged for an identity with no skills', () => {
    const none: GenerationContext = { ...base, skills: [] }
    assert.strictEqual(draftingPrompt.buildPrompt(none, idea), draftingPrompt.buildPrompt(base, idea))
    assert.strictEqual(
      ideationPrompt.buildInstructions(none),
      ideationPrompt.buildInstructions(base)
    )
    assert.strictEqual(
      buildFormatPrompt(none, 'x.thread'),
      buildFormatPrompt(base, 'x.thread')
    )
  })

  it('reads the identity from the account fixture the same way', () => {
    const p = skillProfileOf({
      account: account({ industry: 'Wealth management', accountType: 'company' })
    })
    assert.ok(resolveSkills({ profile: p }).some(s => s.key === 'shared:financial-services'))
  })
})
