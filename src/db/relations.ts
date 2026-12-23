import { relations } from 'drizzle-orm'
import {
  accountsTable,
  audiencesTable,
  blogRevisionsTable,
  blogsTable,
  brandThemesTable,
  documentChunksTable,
  feedbackTable,
  goalsTable,
  ideasTable,
  knowledgeCrawlsTable,
  knowledgeDocumentsTable,
  knowledgeSourcesTable,
  linkedinInsightsTable,
  newslettersTable,
  offeringsTable,
  postCitationsTable,
  postDraftsTable,
  postMediaTable,
  postMetricsTable,
  postSlidesTable,
  postVariantsTable,
  preferencesTable,
  publicationsTable,
  researchFindingsTable,
  runStepsTable,
  runsTable,
  samplePostsTable,
  schedulesTable,
  voiceConfigsTable,
  writingExampleImportsTable
} from './schema'

export const accountsRelations = relations(accountsTable, ({ one, many }) => ({
  brandTheme: one(brandThemesTable),
  voiceConfig: one(voiceConfigsTable),
  preferences: one(preferencesTable),
  schedule: one(schedulesTable),
  linkedinInsights: one(linkedinInsightsTable),
  offerings: many(offeringsTable),
  samplePosts: many(samplePostsTable),
  writingExampleImports: many(writingExampleImportsTable),
  audiences: many(audiencesTable),
  knowledgeSources: many(knowledgeSourcesTable),
  knowledgeDocuments: many(knowledgeDocumentsTable),
  goals: many(goalsTable),
  runs: many(runsTable),
  ideas: many(ideasTable),
  postDrafts: many(postDraftsTable),
  feedback: many(feedbackTable),
  newsletters: many(newslettersTable)
}))

export const voiceConfigsRelations = relations(voiceConfigsTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [voiceConfigsTable.accountId],
    references: [accountsTable.id]
  })
}))

export const offeringsRelations = relations(offeringsTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [offeringsTable.accountId],
    references: [accountsTable.id]
  }),
  ideas: many(ideasTable),
  postDrafts: many(postDraftsTable)
}))

export const samplePostsRelations = relations(samplePostsTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [samplePostsTable.accountId],
    references: [accountsTable.id]
  })
}))

export const writingExampleImportsRelations = relations(
  writingExampleImportsTable,
  ({ one }) => ({
    account: one(accountsTable, {
      fields: [writingExampleImportsTable.accountId],
      references: [accountsTable.id]
    })
  })
)

export const audiencesRelations = relations(audiencesTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [audiencesTable.accountId],
    references: [accountsTable.id]
  })
}))

export const knowledgeSourcesRelations = relations(
  knowledgeSourcesTable,
  ({ one, many }) => ({
    account: one(accountsTable, {
      fields: [knowledgeSourcesTable.accountId],
      references: [accountsTable.id]
    }),
    documents: many(knowledgeDocumentsTable),
    crawls: many(knowledgeCrawlsTable)
  })
)

export const knowledgeCrawlsRelations = relations(
  knowledgeCrawlsTable,
  ({ one }) => ({
    source: one(knowledgeSourcesTable, {
      fields: [knowledgeCrawlsTable.sourceId],
      references: [knowledgeSourcesTable.id]
    })
  })
)

export const knowledgeDocumentsRelations = relations(
  knowledgeDocumentsTable,
  ({ one, many }) => ({
    account: one(accountsTable, {
      fields: [knowledgeDocumentsTable.accountId],
      references: [accountsTable.id]
    }),
    source: one(knowledgeSourcesTable, {
      fields: [knowledgeDocumentsTable.sourceId],
      references: [knowledgeSourcesTable.id]
    }),
    chunks: many(documentChunksTable)
  })
)

export const documentChunksRelations = relations(
  documentChunksTable,
  ({ one }) => ({
    document: one(knowledgeDocumentsTable, {
      fields: [documentChunksTable.documentId],
      references: [knowledgeDocumentsTable.id]
    }),
    account: one(accountsTable, {
      fields: [documentChunksTable.accountId],
      references: [accountsTable.id]
    })
  })
)

export const goalsRelations = relations(goalsTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [goalsTable.accountId],
    references: [accountsTable.id]
  }),
  runs: many(runsTable),
  ideas: many(ideasTable)
}))

export const preferencesRelations = relations(preferencesTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [preferencesTable.accountId],
    references: [accountsTable.id]
  }),
  runs: many(runsTable)
}))

export const runsRelations = relations(runsTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [runsTable.accountId],
    references: [accountsTable.id]
  }),
  goal: one(goalsTable, {
    fields: [runsTable.goalId],
    references: [goalsTable.id]
  }),
  preferenceSet: one(preferencesTable, {
    fields: [runsTable.preferenceSetId],
    references: [preferencesTable.id]
  }),
  steps: many(runStepsTable),
  findings: many(researchFindingsTable),
  ideas: many(ideasTable)
}))

export const runStepsRelations = relations(runStepsTable, ({ one }) => ({
  run: one(runsTable, {
    fields: [runStepsTable.runId],
    references: [runsTable.id]
  })
}))

export const researchFindingsRelations = relations(
  researchFindingsTable,
  ({ one }) => ({
    run: one(runsTable, {
      fields: [researchFindingsTable.runId],
      references: [runsTable.id]
    })
  })
)

export const ideasRelations = relations(ideasTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [ideasTable.accountId],
    references: [accountsTable.id]
  }),
  run: one(runsTable, {
    fields: [ideasTable.runId],
    references: [runsTable.id]
  }),
  goal: one(goalsTable, {
    fields: [ideasTable.goalId],
    references: [goalsTable.id]
  }),
  offering: one(offeringsTable, {
    fields: [ideasTable.offeringId],
    references: [offeringsTable.id]
  }),
  postDrafts: many(postDraftsTable)
}))

export const postDraftsRelations = relations(postDraftsTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [postDraftsTable.accountId],
    references: [accountsTable.id]
  }),
  idea: one(ideasTable, {
    fields: [postDraftsTable.ideaId],
    references: [ideasTable.id]
  }),
  offering: one(offeringsTable, {
    fields: [postDraftsTable.offeringId],
    references: [offeringsTable.id]
  }),
  variants: many(postVariantsTable),
  citations: many(postCitationsTable),
  media: one(postMediaTable),
  slides: many(postSlidesTable),
  feedback: many(feedbackTable)
}))

export const postVariantsRelations = relations(postVariantsTable, ({ one }) => ({
  draft: one(postDraftsTable, {
    fields: [postVariantsTable.draftId],
    references: [postDraftsTable.id]
  })
}))

export const postCitationsRelations = relations(postCitationsTable, ({ one }) => ({
  draft: one(postDraftsTable, {
    fields: [postCitationsTable.draftId],
    references: [postDraftsTable.id]
  })
}))

export const postMediaRelations = relations(postMediaTable, ({ one }) => ({
  draft: one(postDraftsTable, {
    fields: [postMediaTable.draftId],
    references: [postDraftsTable.id]
  })
}))

export const postSlidesRelations = relations(postSlidesTable, ({ one }) => ({
  draft: one(postDraftsTable, {
    fields: [postSlidesTable.draftId],
    references: [postDraftsTable.id]
  })
}))

export const schedulesRelations = relations(schedulesTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [schedulesTable.accountId],
    references: [accountsTable.id]
  })
}))

export const feedbackRelations = relations(feedbackTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [feedbackTable.accountId],
    references: [accountsTable.id]
  }),
  draft: one(postDraftsTable, {
    fields: [feedbackTable.draftId],
    references: [postDraftsTable.id]
  })
}))

export const brandThemesRelations = relations(brandThemesTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [brandThemesTable.accountId],
    references: [accountsTable.id]
  })
}))

export const newslettersRelations = relations(newslettersTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [newslettersTable.accountId],
    references: [accountsTable.id]
  })
}))

export const blogsRelations = relations(blogsTable, ({ one, many }) => ({
  account: one(accountsTable, {
    fields: [blogsTable.accountId],
    references: [accountsTable.id]
  }),
  idea: one(ideasTable, {
    fields: [blogsTable.ideaId],
    references: [ideasTable.id]
  }),
  goal: one(goalsTable, {
    fields: [blogsTable.goalId],
    references: [goalsTable.id]
  }),
  revisions: many(blogRevisionsTable)
}))

export const blogRevisionsRelations = relations(blogRevisionsTable, ({ one }) => ({
  blog: one(blogsTable, {
    fields: [blogRevisionsTable.blogId],
    references: [blogsTable.id]
  })
}))

export const linkedinInsightsRelations = relations(
  linkedinInsightsTable,
  ({ one }) => ({
    account: one(accountsTable, {
      fields: [linkedinInsightsTable.accountId],
      references: [accountsTable.id]
    })
  })
)

export const postMetricsRelations = relations(postMetricsTable, ({ one }) => ({
  account: one(accountsTable, {
    fields: [postMetricsTable.accountId],
    references: [accountsTable.id]
  }),
  draft: one(postDraftsTable, {
    fields: [postMetricsTable.draftId],
    references: [postDraftsTable.id]
  }),
  publication: one(publicationsTable, {
    fields: [postMetricsTable.publicationId],
    references: [publicationsTable.id]
  })
}))
