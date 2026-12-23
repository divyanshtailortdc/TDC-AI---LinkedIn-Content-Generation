import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  getStepIndex,
  SETUP_STEPS,
  visibleSetupSteps
} from '../src/components/account-setup/steps'
import {
  AI_SKILL_IDS,
  AI_SKILLS,
  DEFAULT_COMPETITOR_REFRESH_DAYS,
  isAiSkillEnabled,
  isAiSkillId,
  resolveAiSkills,
  withAiSkillEnabled,
  withCompetitorRefreshDays
} from '../src/lib/ai-skills/registry'
import { resolvePreferences } from '../src/lib/ai/context-blocks'

describe('AI skills registry', () => {
  it('defines every capability once', () => {
    assert.deepStrictEqual(
      Object.keys(AI_SKILLS).sort(),
      [...AI_SKILL_IDS].sort()
    )
    for (const id of AI_SKILL_IDS) assert.strictEqual(AI_SKILLS[id].id, id)
  })

  it('keeps today’s behaviour for identities that never set anything', () => {
    for (const raw of [undefined, null, {}, 'junk', [], 42]) {
      const skills = resolveAiSkills(raw)
      assert.strictEqual(
        skills.competitor_intelligence.enabled,
        false,
        'competitor research is opt-in'
      )
      assert.strictEqual(skills.content_gap_finder.enabled, true)
      assert.strictEqual(skills.trend_intelligence.enabled, true)
      assert.strictEqual(skills.humanization.enabled, true)
      assert.strictEqual(
        skills.custom_skills.enabled,
        true,
        'skills keep working'
      )
      assert.strictEqual(
        skills.competitor_intelligence.refreshDays,
        DEFAULT_COMPETITOR_REFRESH_DAYS
      )
    }
  })

  it('reads saved switches and ignores malformed values', () => {
    const skills = resolveAiSkills({
      competitor_intelligence: { enabled: true, refreshDays: 7 },
      humanization: { enabled: false },
      trend_intelligence: { enabled: 'no' },
      content_gap_finder: 'off'
    })
    assert.strictEqual(skills.competitor_intelligence.enabled, true)
    assert.strictEqual(skills.competitor_intelligence.refreshDays, 7)
    assert.strictEqual(skills.humanization.enabled, false)
    assert.strictEqual(
      skills.trend_intelligence.enabled,
      true,
      'a non-boolean falls back to the default'
    )
    assert.strictEqual(skills.content_gap_finder.enabled, true)
    assert.strictEqual(
      resolveAiSkills({ competitor_intelligence: { refreshDays: 3 } })
        .competitor_intelligence.refreshDays,
      DEFAULT_COMPETITOR_REFRESH_DAYS,
      'an interval outside the offered ones is not used'
    )
  })

  it('switches are independent: turning one off keeps every other saved value', () => {
    const saved = {
      competitor_intelligence: { enabled: true, refreshDays: 30 },
      humanization: { enabled: false }
    }
    const next = withAiSkillEnabled(saved, 'trend_intelligence', false)
    assert.deepStrictEqual(next, {
      competitor_intelligence: { enabled: true, refreshDays: 30 },
      humanization: { enabled: false },
      trend_intelligence: { enabled: false }
    })
    // Turning competitor intelligence off keeps its interval.
    const off = withAiSkillEnabled(next, 'competitor_intelligence', false)
    assert.deepStrictEqual(off.competitor_intelligence, {
      enabled: false,
      refreshDays: 30
    })
    assert.deepStrictEqual(off.humanization, { enabled: false })
    // The input is not mutated.
    assert.strictEqual(saved.competitor_intelligence.enabled, true)
  })

  it('accepts only the offered refresh intervals', () => {
    assert.deepStrictEqual(
      withCompetitorRefreshDays({ humanization: { enabled: false } }, 7),
      {
        humanization: { enabled: false },
        competitor_intelligence: { refreshDays: 7 }
      }
    )
    assert.throws(() => withCompetitorRefreshDays({}, 1))
  })

  it('isAiSkillEnabled uses the defaults when a context carries no settings', () => {
    assert.strictEqual(isAiSkillEnabled(undefined, 'humanization'), true)
    assert.strictEqual(isAiSkillEnabled({}, 'competitor_intelligence'), false)
    const prefs = {
      aiSkills: resolveAiSkills({ humanization: { enabled: false } })
    }
    assert.strictEqual(isAiSkillEnabled(prefs, 'humanization'), false)
    assert.strictEqual(isAiSkillEnabled(prefs, 'trend_intelligence'), true)
  })

  it('resolvePreferences carries the switches to generation', () => {
    const prefs = resolvePreferences(undefined, undefined)
    assert.strictEqual(prefs.aiSkills?.trend_intelligence.enabled, true)
    assert.strictEqual(prefs.aiSkills?.competitor_intelligence.enabled, false)
  })

  it('guards ids from the client', () => {
    assert.ok(isAiSkillId('humanization'))
    assert.ok(!isAiSkillId('quality_judge'), 'the quality judge was removed')
    assert.ok(
      !isAiSkillId('learning'),
      'Learned Preferences keeps its own switch'
    )
    assert.ok(!isAiSkillId('drop table'))
  })
})

describe('setup steps follow the AI switches', () => {
  it('shows the Competitors step only while Competitor Intelligence is on', () => {
    const keys = (on: boolean) =>
      visibleSetupSteps({
        competitor_intelligence: on,
        custom_skills: true
      }).map(s => s.key)
    assert.ok(keys(true).includes('competitors'))
    assert.ok(!keys(false).includes('competitors'))
    // Every other step stays, in order.
    assert.deepStrictEqual(
      keys(false),
      SETUP_STEPS.filter(s => s.key !== 'competitors').map(s => s.key)
    )
    // Missing states count as off for a capability-bound step.
    assert.ok(!visibleSetupSteps({}).some(s => s.key === 'competitors'))
  })

  it('Back and Next skip a hidden step', () => {
    const steps = visibleSetupSteps({
      competitor_intelligence: false,
      custom_skills: true
    })
    const preferences = getStepIndex('/identity/preferences', steps)
    assert.strictEqual(steps[preferences]!.key, 'preferences')
    assert.strictEqual(steps[preferences + 1]!.key, 'skills')
    const withIt = visibleSetupSteps({
      competitor_intelligence: true,
      custom_skills: true
    })
    assert.strictEqual(
      withIt[getStepIndex('/identity/preferences', withIt) + 1]!.key,
      'competitors'
    )
  })
})

describe('the Skills switch', () => {
  it('hides the Skills step while off, and Back/Next skip it', () => {
    const steps = visibleSetupSteps({
      competitor_intelligence: false,
      custom_skills: false
    })
    assert.ok(!steps.some(s => s.key === 'skills'))
    const preferences = getStepIndex('/identity/preferences', steps)
    assert.strictEqual(steps[preferences + 1]!.key, 'runs')
  })

  it('is stored with the other switches and independent of them', () => {
    const next = withAiSkillEnabled(
      { competitor_intelligence: { enabled: true } },
      'custom_skills',
      false
    )
    assert.strictEqual(resolveAiSkills(next).custom_skills.enabled, false)
    assert.strictEqual(
      resolveAiSkills(next).competitor_intelligence.enabled,
      true
    )
  })
})
