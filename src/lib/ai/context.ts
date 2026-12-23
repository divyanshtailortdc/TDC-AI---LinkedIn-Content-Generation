import { db } from '@/db'
import {
  accountsTable,
  audiencesTable,
  brandThemesTable,
  feedbackTable,
  goalsTable,
  ideasTable,
  knowledgeDocumentsTable,
  offeringsTable,
  platformInsightsTable,
  postDraftsTable,
  preferencesTable,
  samplePostsTable,
  writingExampleImportsTable,
  voiceConfigsTable,
  type Idea
} from '@/db/schema'
import { resolveBrandTheme, type ResolvedBrandTheme } from '@/lib/brand/theme'
import { getPlatform } from '@/lib/platforms'
import { DEFAULT_FORMAT } from '@/lib/formats'
import { insightsInUse, type InsightRow } from '@/lib/profile-insights/in-use'
import { isOldNews } from '~/lib/intel/settings'
import {
  addGoalSkills,
  chosenSkills,
  cleanSkillChoice,
  type SkillChoice,
  type SkillRecord
} from '@/lib/skill-library'
import { listSkills } from '@/lib/skill-library/server'
import { resolveAiSkills } from '@/lib/ai-skills/registry'
import { loadReviewHistory } from './review-history'
import { loadLearningContext } from '@/lib/learning/store'
import { loadPerformanceContext } from '@/lib/performance/store'
import { and, desc, eq, isNotNull, ne, sql } from 'drizzle-orm'
import {
  EMPTY_HISTORY,
  resolvePreferences,
  withIdeaGoal,
  type GenerationContext,
  type ReviewHistory
} from './context-blocks'

export * from './context-blocks'

/**
 * Every generation stage reads its settings through this module: this file
 * loads them, ./context-blocks turns them into prompt text.
 */

/**
 * The brand theme without its logo file: every stage loads the context, and
 * only compositing an image needs the bytes (see ~/lib/media/brand-logo).
 */
export async function loadBrandTheme(accountId: string): Promise<ResolvedBrandTheme> {
  const t = brandThemesTable
  const [row] = await db
    .select({
      primaryColor: t.primaryColor,
      accentColor: t.accentColor,
      backgroundColor: t.backgroundColor,
      headingFont: t.headingFont,
      bodyFont: t.bodyFont,
      visualStyle: t.visualStyle,
      backgroundPattern: t.backgroundPattern,
      showLogo: t.showLogo,
      footerText: t.footerText,
      hasLogo: sql<boolean>`${t.logoImage} is not null`
    })
    .from(brandThemesTable)
    .where(eq(brandThemesTable.accountId, accountId))
    .limit(1)
  return resolveBrandTheme(row)
}

/**
 * Every platform analysis of the identity's profile links; insightsInUse
 * decides which of them prompts read.
 */
async function loadPlatformInsightRows(accountId: string): Promise<InsightRow[]> {
  return db
    .select({
      platform: platformInsightsTable.platform,
      profileUrl: platformInsightsTable.profileUrl,
      insights: platformInsightsTable.insights
    })
    .from(platformInsightsTable)
    .where(eq(platformInsightsTable.accountId, accountId))
}

/**
 * `goalIds` are the goals this generation serves, in the order given; ids
 * that are not this account's are ignored. Without it, the account's active
 * goals, newest first: what settings screens and goal suggestions read.
 *
 * `lintOnly` loads just what the quality checks read (buildPostLintOptions):
 * the voice, sample posts, offerings (figures, links and the products a post
 * may name, in the author's details), preferences and goals. Audiences,
 * knowledge, review history, brand and learning are left empty, so a
 * context loaded this way must not be used to write a prompt.
 */
export async function loadGenerationContext(
  accountId: string,
  options?: {
    goalIds?: string[]
    lintOnly?: boolean
    /** The platform the posts are for (a post's own); the default when absent. */
    platform?: string | null
    /**
     * The skills picked for this work (SkillChoice); null or absent for the
     * identity's "always on" ones. lintOnly contexts carry none.
     */
    skills?: SkillChoice
  }
): Promise<GenerationContext> {
  const platform = getPlatform(options?.platform)
  const full = !options?.lintOnly
  const [
    account,
    voice,
    offerings,
    audiences,
    knowledgeDocs,
    samplePosts,
    writingExampleImports,
    allGoals,
    preferences,
    history,
    brand,
    insightRows,
    learning,
    skillLibrary,
    performance
  ] = await Promise.all([
    db.query.accountsTable.findFirst({ where: eq(accountsTable.id, accountId) }),
    db.query.voiceConfigsTable.findFirst({
      where: eq(voiceConfigsTable.accountId, accountId)
    }),
    db.query.offeringsTable.findMany({
      where: eq(offeringsTable.accountId, accountId)
    }),
    full
      ? db.query.audiencesTable.findMany({
          where: eq(audiencesTable.accountId, accountId)
        })
      : [],
    full
      ? db.query.knowledgeDocumentsTable.findMany({
          // See ContextKnowledgeDocument.
          columns: { content: false, contentHash: false },
          // Only documents in use: a crawled page not read yet, removed from
          // its site, excluded or failing is not knowledge.
          where: and(
            eq(knowledgeDocumentsTable.accountId, accountId),
            eq(knowledgeDocumentsTable.status, 'active')
          )
        })
      : [],
    db.query.samplePostsTable.findMany({
      where: eq(samplePostsTable.accountId, accountId)
    }),
    db.query.writingExampleImportsTable.findMany({
      where: and(
        eq(writingExampleImportsTable.accountId, accountId),
        eq(writingExampleImportsTable.isActive, true)
      ),
      orderBy: [desc(writingExampleImportsTable.updatedAt)],
      limit: 4
    }),
    db.query.goalsTable.findMany({ where: eq(goalsTable.accountId, accountId) }),
    db.query.preferencesTable.findFirst({
      where: eq(preferencesTable.accountId, accountId)
    }),
    full ? loadReviewHistory(db, accountId) : EMPTY_HISTORY,
    full ? loadBrandTheme(accountId) : resolveBrandTheme(undefined),
    full ? loadPlatformInsightRows(accountId) : [],
    // What the author's own feedback taught (src/lib/learning).
    full ? loadLearningContext(accountId) : undefined,
    full ? loadSkillLibrary(accountId) : [],
    // What its published posts' results taught (src/lib/performance).
    full ? loadPerformance(accountId) : undefined
  ])

  if (!account) {
    throw new Error(`Account ${accountId} not found`)
  }

  // Keep imported examples out of factual knowledge. The newest four become
  // few-shot writing examples for posts and blogs.
  const importedExamples = writingExampleImports
    .flatMap(share =>
      share.examples.map((content, index) => ({
        id: `${share.id}:${index}`,
        accountId: share.accountId,
        content,
        performedWell: false,
        engagementNote: null,
        isActive: true,
        platform: 'linkedin',
        createdAt: share.updatedAt,
        exampleSource: 'ai-import' as const
      }))
    )
    .slice(0, 4)

  // Paused goals from before the identity was switched to another company
  // are the old company's: no prompt lists them, and no post may link where
  // they pointed. Turning one back on makes it count again.
  const since = account.contextSince
  const goals = since
    ? allGoals.filter(g => g.isActive || g.createdAt >= since)
    : allGoals

  const selectedGoals = options?.goalIds
    ? options.goalIds
        .map(id => goals.find(g => g.id === id))
        .filter((g): g is (typeof goals)[number] => Boolean(g))
    : goals
        .filter(g => g.isActive)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

  // The work's skills, plus those picked on the goals it is written for. Only
  // goals it names: without goalIds it is for no goal in particular. Skills
  // turned off (Settings → Configurations): none at all, always-on included.
  const skills = resolveAiSkills(preferences?.aiSkills).custom_skills.enabled
    ? addGoalSkills(
        skillLibrary,
        chosenSkills(skillLibrary, options?.skills),
        options?.goalIds ? selectedGoals : []
      )
    : []

  return {
    account,
    voice: voice ?? null,
    offerings: offerings.filter(o => o.isActive),
    audiences,
    // Saved news past its age stays in the Knowledge base, but no prompt,
    // retrieval or evidence reads it (src/lib/intel/settings.ts).
    knowledgeDocs: knowledgeDocs.filter(doc => !isOldNews(doc)),
    samplePosts: [
      ...importedExamples,
      ...samplePosts.filter(s => s.isActive)
    ],
    goals,
    selectedGoals,
    primaryGoal: selectedGoals[0] ?? null,
    preferencesId: preferences?.id ?? null,
    prefs: resolvePreferences(preferences, voice, platform),
    history,
    brand,
    platform,
    // What its profiles showed, while they are still this identity's.
    platformInsights: insightsInUse(insightRows, account),
    ...(learning ? { learning } : {}),
    ...(performance ? { performance } : {}),
    skills
  }
}

/** What results taught; nothing when they cannot be read, so writing goes on. */
async function loadPerformance(accountId: string) {
  try {
    return await loadPerformanceContext(db, accountId)
  } catch (error) {
    console.error(`Could not read the post results of identity ${accountId}:`, error)
    return undefined
  }
}

/** The identity's skills; none when they cannot be read, so writing goes on. */
async function loadSkillLibrary(accountId: string): Promise<SkillRecord[]> {
  try {
    return await listSkills(accountId)
  } catch (error) {
    console.error(`Could not read the skills of identity ${accountId}:`, error)
    return []
  }
}

/**
 * The context for writing up one idea, with that idea's own goals only.
 * `lintOnly` as for loadGenerationContext.
 */
export async function loadIdeaContext(
  idea: Pick<Idea, 'id' | 'accountId' | 'goalId' | 'goalIds' | 'goalSnapshot'> & {
    skillIds?: Idea['skillIds']
  },
  options?: {
    lintOnly?: boolean
    platform?: string | null
    /** Overrides the idea's own skills (Regenerate's picker). */
    skills?: SkillChoice
  }
): Promise<GenerationContext> {
  const ctx = await loadGenerationContext(idea.accountId, {
    goalIds: idea.goalIds?.length ? idea.goalIds : idea.goalId ? [idea.goalId] : [],
    lintOnly: options?.lintOnly,
    platform: options?.platform,
    // The skills picked for its posts, else its run's (copied onto it).
    skills:
      options?.skills !== undefined ? options.skills : cleanSkillChoice(idea.skillIds)
  })
  return withIdeaGoal(ctx, idea)
}
