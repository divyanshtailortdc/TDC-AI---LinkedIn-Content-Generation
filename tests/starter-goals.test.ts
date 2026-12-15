import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  buildPrompt,
  buildStarterGoalsPrompt
} from '../src/lib/ai/skills/profile-setup/prompt'
import {
  EMPTY_SUGGESTIONS,
  type IdentitySetupSuggestions
} from '../src/lib/ai/skills/profile-setup/schema'
import { buildStarterGoals } from '../src/lib/ai/skills/profile-setup/starter-goals'
import { parseCreateProgress } from '../src/lib/onboarding/create-progress'

const entry = <T>(value: T) => ({
  value,
  kind: 'recommendation' as const,
  confidence: 'high' as const
})

const withMainGoal: IdentitySetupSuggestions = {
  ...EMPTY_SUGGESTIONS,
  goals: {
    title: entry('Win clinic clients'),
    objectiveType: entry('lead_gen' as const),
    keyMessage: entry('Booking software pays for itself in a month.'),
    desiredAction: entry('Book a demo'),
    targetUrl: entry('https://clinicbook.example/demo'),
    linkStrategy: entry('first_comment' as const),
    missing: []
  }
}

const more = (goals: Array<Record<string, unknown>>) => ({ moreGoals: goals })

const context = {
  providedUrls: [
    'https://clinicbook.example/demo',
    'https://clinicbook.example'
  ],
  figureCorpus: 'ClinicBook helps 40 clinics in Pune book patients online.',
  platforms: ['linkedin', 'instagram'] as Array<'linkedin' | 'instagram'>,
  styles: { linkedin: 'professional', instagram: 'casual' } as const
}

const goal = (overrides: Record<string, unknown> = {}) => ({
  title: 'Show clinic know-how',
  objectiveType: 'authority',
  keyMessage: 'Small clinics can run like big ones.',
  desiredAction: '',
  targetUrl: '',
  platforms: [],
  ...overrides
})

describe('the goals a new identity is created with', () => {
  it('puts the main goal first, then the extra ones', () => {
    const goals = buildStarterGoals(
      more([
        goal(),
        goal({ title: 'Grow the clinic community', objectiveType: 'community' })
      ]),
      withMainGoal,
      context
    )
    assert.deepEqual(
      goals.map(g => g.title),
      [
        'Win clinic clients',
        'Show clinic know-how',
        'Grow the clinic community'
      ]
    )
    assert.deepEqual(goals[0]!.ctas, [
      { action: 'Book a demo', url: 'https://clinicbook.example/demo' }
    ])
    assert.equal(goals[1]!.linkStrategy, 'first_comment')
  })

  it('keeps at most three', () => {
    const goals = buildStarterGoals(
      more([
        goal({ title: 'One' }),
        goal({ title: 'Two', objectiveType: 'awareness' }),
        goal({ title: 'Three', objectiveType: 'engagement' })
      ]),
      withMainGoal,
      context
    )
    assert.equal(goals.length, 3)
  })

  it('drops a repeated title, an empty key message and an unknown objective', () => {
    const goals = buildStarterGoals(
      more([
        goal({ title: 'win clinic clients' }),
        goal({ title: 'No message', keyMessage: '  ' }),
        goal({ title: 'Odd', objectiveType: 'world_domination' })
      ]),
      withMainGoal,
      context
    )
    assert.deepEqual(
      goals.map(g => g.title),
      ['Win clinic clients']
    )
  })

  it('drops a goal with a figure the user never gave', () => {
    const goals = buildStarterGoals(
      more([
        goal({
          title: 'Backed',
          keyMessage: '40 clinics already book online.'
        }),
        goal({ title: 'Invented', keyMessage: 'We doubled 300 clinics.' })
      ]),
      withMainGoal,
      context
    )
    assert.deepEqual(
      goals.map(g => g.title),
      ['Win clinic clients', 'Backed']
    )
  })

  it('keeps only links the user wrote, in their form', () => {
    const goals = buildStarterGoals(
      more([
        goal({ title: 'Theirs', targetUrl: 'https://clinicbook.example/' }),
        goal({
          title: 'Made up',
          objectiveType: 'awareness',
          targetUrl: 'https://other.example/x'
        })
      ]),
      withMainGoal,
      context
    )
    assert.deepEqual(goals[1]!.ctas, [{ action: '', url: 'https://clinicbook.example' }])
    assert.deepEqual(goals[2]!.ctas, [])
  })

  it('drops lead generation when every platform is casual', () => {
    const goals = buildStarterGoals(
      more([
        goal({ title: 'Leads', objectiveType: 'lead_gen' }),
        goal({ title: 'Followers', objectiveType: 'grow_audience' })
      ]),
      EMPTY_SUGGESTIONS,
      { ...context, styles: { linkedin: 'casual', instagram: 'fun' } }
    )
    assert.deepEqual(
      goals.map(g => g.title),
      ['Followers']
    )
  })

  it('scopes a goal to some platforms, and treats all of them as none', () => {
    const goals = buildStarterGoals(
      more([
        goal({ title: 'Some', platforms: ['instagram', 'x'] }),
        goal({
          title: 'All',
          objectiveType: 'awareness',
          platforms: ['linkedin', 'instagram']
        })
      ]),
      EMPTY_SUGGESTIONS,
      context
    )
    assert.deepEqual(goals[0]!.platforms, ['instagram'])
    assert.deepEqual(goals[1]!.platforms, [])
  })

  it('reads an answer with no extra goals, or a broken one', () => {
    assert.equal(buildStarterGoals({}, withMainGoal, context).length, 1)
    assert.equal(buildStarterGoals(null, EMPTY_SUGGESTIONS, context).length, 0)
    assert.equal(
      buildStarterGoals({ moreGoals: 'nope' }, EMPTY_SUGGESTIONS, context)
        .length,
      0
    )
  })

  it('are asked for by their own prompt, not the setup one', () => {
    assert.match(
      buildStarterGoalsPrompt('I run ClinicBook.', []),
      /<starter_goals>/
    )
    assert.doesNotMatch(buildPrompt('I run ClinicBook.', []), /<starter_goals>/)
  })

  it('are kept with the create progress, and bad ones dropped', () => {
    const progress = parseCreateProgress(
      JSON.stringify({
        v: 1,
        step: 'review',
        platforms: ['linkedin'],
        goals: [goal(), { title: 'No objective', keyMessage: 'x' }, 'junk']
      })
    )
    assert.ok(progress)
    assert.deepEqual(
      progress.goals.map(g => g.title),
      ['Show clinic know-how']
    )
    assert.deepEqual(
      parseCreateProgress(
        JSON.stringify({ v: 1, step: 'where', platforms: [] })
      )?.goals,
      []
    )
  })
})
