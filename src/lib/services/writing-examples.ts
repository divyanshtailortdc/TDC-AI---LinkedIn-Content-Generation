import 'server-only'

import { and, desc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { writingExampleImportsTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { idSchema } from '@/lib/ids'
import { parsePublicHttpUrl, UnsafeUrlError } from '@/lib/safe-url'
import { AccountIdSchema, parseSetupPayload, SetupInputError } from '@/lib/setup-payloads'
import { z } from 'zod'

const ExampleImportIdSchema = idSchema('Invalid writing example import')

const SaveWritingExamplesSchema = z.object({
  accountId: AccountIdSchema,
  sourceUrl: z.string().trim().min(1).max(2000).nullable().optional(),
  sourceTitle: z.string().trim().min(1).max(300),
  examples: z
    .array(
      z
        .string()
        .trim()
        .min(21, 'Each example must contain at least 21 characters.')
        .max(12_000)
    )
    .min(1, 'Add at least one writing example.')
    .max(4, 'Save up to four examples from one conversation.')
}).superRefine((value, ctx) => {
  if (value.examples.reduce((sum, example) => sum + example.length, 0) > 40_000) {
    ctx.addIssue({
      code: 'custom',
      message: 'Keep the examples under 40,000 characters in total.'
    })
  }
})

function publicSourceUrl(input: string): URL {
  try {
    return parsePublicHttpUrl(input)
  } catch (error) {
    throw new SetupInputError(
      error instanceof UnsafeUrlError
        ? error.message
        : 'Enter a public HTTP or HTTPS share link.'
    )
  }
}

function providerFromUrl(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (host === 'chatgpt.com' || host.endsWith('.openai.com')) return 'ChatGPT'
  if (host === 'claude.ai' || host.endsWith('.claude.ai')) return 'Claude'
  if (host === 'gemini.google.com') return 'Gemini'
  if (host === 'copilot.microsoft.com') return 'Copilot'
  if (host === 'grok.com') return 'Grok'
  if (host === 'perplexity.ai' || host.endsWith('.perplexity.ai')) return 'Perplexity'
  return host.slice(0, 100)
}

export async function saveWritingExamplesForActor(
  userId: string,
  rawPayload: unknown
) {
  const payload = parseSetupPayload(SaveWritingExamplesSchema, rawPayload)
  await requireOwnedAccount(userId, payload.accountId)
  const sourceUrl = payload.sourceUrl
    ? publicSourceUrl(payload.sourceUrl).toString()
    : null
  const sourceProvider = sourceUrl
    ? providerFromUrl(new URL(sourceUrl))
    : 'Pasted conversation'

  const values = {
    accountId: payload.accountId,
    sourceUrl,
    sourceTitle: payload.sourceTitle,
    sourceProvider,
    examples: payload.examples
  }
  const inserted = db.insert(writingExampleImportsTable).values(values)
  const [row] = sourceUrl
    ? await inserted
        .onConflictDoUpdate({
          target: [
            writingExampleImportsTable.accountId,
            writingExampleImportsTable.sourceUrl
          ],
          set: {
            sourceTitle: payload.sourceTitle,
            sourceProvider,
            examples: payload.examples,
            isActive: true,
            updatedAt: new Date()
          }
        })
        .returning({ id: writingExampleImportsTable.id })
    : await inserted.returning({ id: writingExampleImportsTable.id })

  return { importId: row?.id }
}

export async function deleteWritingExampleImportForActor(
  userId: string,
  rawAccountId: string,
  rawImportId: string
) {
  const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
  const importId = parseSetupPayload(ExampleImportIdSchema, rawImportId)
  await requireOwnedAccount(userId, accountId)

  const [deleted] = await db
    .delete(writingExampleImportsTable)
    .where(
      and(
        eq(writingExampleImportsTable.id, importId),
        eq(writingExampleImportsTable.accountId, accountId)
      )
    )
    .returning({ id: writingExampleImportsTable.id })
  if (!deleted) throw new SetupInputError('Writing example import not found.')
  return { importId: deleted.id }
}

export async function listWritingExampleImports(accountId: string) {
  return db
    .select({
      id: writingExampleImportsTable.id,
      sourceUrl: writingExampleImportsTable.sourceUrl,
      sourceTitle: writingExampleImportsTable.sourceTitle,
      sourceProvider: writingExampleImportsTable.sourceProvider,
      examples: writingExampleImportsTable.examples,
      isActive: writingExampleImportsTable.isActive,
      updatedAt: writingExampleImportsTable.updatedAt
    })
    .from(writingExampleImportsTable)
    .where(eq(writingExampleImportsTable.accountId, accountId))
    .orderBy(desc(writingExampleImportsTable.updatedAt))
}
