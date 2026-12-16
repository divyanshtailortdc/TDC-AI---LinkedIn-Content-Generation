import type { Metadata } from 'next'
import { SetupShell } from '@/components/account-setup/setup-shell'
import { db } from '@/db'
import { intelMentionsTable, knowledgeDocumentsTable } from '@/db/schema'
import { requireIdentity } from '@/lib/identity'
import { scopeForRow } from '@/lib/knowledge/scope'
import { listWebsiteSources } from '@/lib/knowledge/sources'
import { parsePage } from '@/lib/pagination'
import { and, count, desc, eq, ne } from 'drizzle-orm'
import { env } from '~/env'
import { isOldNews } from '~/lib/intel/settings'
import { listWritingExampleImports } from '@/lib/services/writing-examples'
import { KnowledgeClient } from './knowledge-client'
import { KnowledgeViews, parseKnowledgeView } from './knowledge-views'
import { loadNewsletterStories, parseNewsletterQuery } from './newsletter-data'
import { NewsletterKnowledge } from './newsletter-knowledge'
import { WebsiteKnowledge } from './website-knowledge'

export const metadata: Metadata = { title: 'Knowledge · Account Setup' }

export default async function KnowledgePage({
  searchParams
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const account = await requireIdentity()
  const id = account.id
  const params = await searchParams
  const view = parseKnowledgeView(params.view)

  // Website pages (sourceType 'site') are listed under Websites, not here.
  const notSitePage = ne(knowledgeDocumentsTable.sourceType, 'site')
  const [[documents], [websitePages], [stories]] = await Promise.all([
    db
      .select({ n: count() })
      .from(knowledgeDocumentsTable)
      .where(and(eq(knowledgeDocumentsTable.accountId, id), notSitePage)),
    db
      .select({ n: count() })
      .from(knowledgeDocumentsTable)
      .where(
        and(
          eq(knowledgeDocumentsTable.accountId, id),
          eq(knowledgeDocumentsTable.sourceType, 'site'),
          eq(knowledgeDocumentsTable.status, 'active')
        )
      ),
    db
      .select({ n: count() })
      .from(intelMentionsTable)
      .where(eq(intelMentionsTable.accountId, id))
  ])
  const views = (
    <KnowledgeViews
      view={view}
      documents={documents?.n ?? 0}
      websitePages={websitePages?.n ?? 0}
      stories={stories?.n ?? 0}
    />
  )

  if (view === 'websites') {
    // requireIdentity found the signed-in user's own identity.
    const sources = await listWebsiteSources(scopeForRow({ accountId: account.id }))
    // Nothing here is a form with Edit and Save: each website has its own
    // buttons. Keyed by view, like the newsletters view below.
    return (
      <SetupShell key="websites" account={account}>
        {views}
        <WebsiteKnowledge
          initialSources={sources}
          ownWebsiteUrl={account.websiteUrl ?? null}
          crawlingOn={env.KNOWLEDGE_CRAWL !== 'off'}
        />
      </SetupShell>
    )
  }

  if (view === 'newsletters') {
    const query = parseNewsletterQuery(params.q)
    const page = await loadNewsletterStories(id, {
      page: parsePage(params.page),
      query
    })
    // Nothing here is edited as a form, so the step has no Edit or Save.
    // Keyed by view: the frame decides on Edit when it first renders, and
    // switching tabs would otherwise keep the documents view's decision.
    return (
      <SetupShell key="newsletters" account={account}>
        {views}
        <NewsletterKnowledge
          stories={page.stories}
          pageInfo={page.pageInfo}
          query={query}
        />
      </SetupShell>
    )
  }

  // Not `content`: the full text of every document would ship to the browser,
  // and the list shows only the summary and claims.
  const [docs, writingExampleImports] = await Promise.all([
    db
      .select({
        id: knowledgeDocumentsTable.id,
        title: knowledgeDocumentsTable.title,
        sourceType: knowledgeDocumentsTable.sourceType,
        sourceUrl: knowledgeDocumentsTable.sourceUrl,
        summary: knowledgeDocumentsTable.summary,
        keyClaims: knowledgeDocumentsTable.keyClaims,
        wordCount: knowledgeDocumentsTable.wordCount,
        publishedAt: knowledgeDocumentsTable.publishedAt,
        createdAt: knowledgeDocumentsTable.createdAt
      })
      .from(knowledgeDocumentsTable)
      .where(and(eq(knowledgeDocumentsTable.accountId, id), notSitePage))
      .orderBy(desc(knowledgeDocumentsTable.createdAt)),
    listWritingExampleImports(id)
  ])

  return (
    <SetupShell
      key="documents"
      account={account}
      hasSavedData={docs.length > 0 || writingExampleImports.length > 0}
    >
      {views}
      <KnowledgeClient
        accountId={account.id}
        initialDocs={docs.map(doc => ({ ...doc, oldNews: isOldNews(doc) }))}
        initialWritingExampleImports={writingExampleImports}
      />
    </SetupShell>
  )
}
