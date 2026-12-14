'use server'

import { IDENTITY_PATH } from '@/lib/identity'
import {
  looksLikeBotCheck,
  looksLikePlaceholderPage,
  scrapeUrl
} from '@/lib/scraper'
import { requireUser } from '@/lib/session'
import { setupAction } from '@/lib/setup-action'
import {
  deleteKnowledgeDocumentForActor,
  saveKnowledgeDocumentForActor,
  type KnowledgeDocumentInput
} from '@/lib/services/knowledge'
import {
  deleteWritingExampleImportForActor,
  saveWritingExamplesForActor
} from '@/lib/services/writing-examples'
import { revalidatePath } from 'next/cache'

export async function fetchUrlPreview(url: string) {
  await requireUser()
  try {
    const scraped = await scrapeUrl(url)

    if (looksLikeBotCheck(scraped.title, scraped.content)) {
      return {
        success: false,
        error:
          "This site shows a security check to automated readers, so its pages can't be fetched. Open the page in your browser, copy the text, and add it on the Paste text tab instead."
      }
    }
    if (looksLikePlaceholderPage(scraped.title, scraped.content)) {
      return {
        success: false,
        error:
          'That URL returned an error or placeholder page rather than an article. Check the link, or copy the text into the Paste text tab instead.'
      }
    }

    return {
      success: true,
      url: /^[a-z][a-z0-9+.-]*:/i.test(url.trim())
        ? url.trim()
        : `https://${url.trim()}`,
      title: scraped.title,
      content: scraped.content,
      wordCount: scraped.wordCount
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message || 'Failed to fetch and extract URL'
    }
  }
}

export async function fetchWritingExamplePreview(url: string) {
  await requireUser()
  try {
    const scraped = await scrapeUrl(url)
    if (looksLikePlaceholderPage(scraped.title, scraped.content)) {
      return {
        success: false,
        error:
          'This share page did not expose the conversation text. Try another public link or choose Paste conversation.'
      }
    }
    return {
      success: true,
      url: /^[a-z][a-z0-9+.-]*:/i.test(url.trim())
        ? url.trim()
        : `https://${url.trim()}`,
      title: scraped.title,
      content: scraped.content,
      wordCount: scraped.wordCount
    }
  } catch {
    return {
      success: false,
      error:
        'Could not read this public conversation link. Try another share link or choose Paste conversation.'
    }
  }
}

export async function saveKnowledgeDocument(rawPayload: KnowledgeDocumentInput) {
  const user = await requireUser()
  return setupAction(async () => {
    const res = await saveKnowledgeDocumentForActor(user.id, rawPayload)
    revalidatePath(`${IDENTITY_PATH}/knowledge`)
    revalidatePath(IDENTITY_PATH)
    revalidatePath('/')
    return res
  })
}

export async function deleteKnowledgeDocument(
  rawDocId: string,
  rawAccountId: string
) {
  const user = await requireUser()
  return setupAction(async () => {
    await deleteKnowledgeDocumentForActor(
      { userId: user.id, accountId: rawAccountId },
      rawDocId
    )
    revalidatePath(`${IDENTITY_PATH}/knowledge`)
    revalidatePath(IDENTITY_PATH)
    revalidatePath('/')
    return {}
  })
}

export async function saveWritingExamples(rawPayload: unknown) {
  const user = await requireUser()
  return setupAction(async () => {
    const res = await saveWritingExamplesForActor(user.id, rawPayload)
    revalidatePath(`${IDENTITY_PATH}/knowledge`)
    revalidatePath(`${IDENTITY_PATH}/voice`)
    revalidatePath('/')
    return res
  })
}

export async function deleteWritingExampleImport(
  rawImportId: string,
  rawAccountId: string
) {
  const user = await requireUser()
  return setupAction(async () => {
    const res = await deleteWritingExampleImportForActor(
      user.id,
      rawAccountId,
      rawImportId
    )
    revalidatePath(`${IDENTITY_PATH}/knowledge`)
    revalidatePath(`${IDENTITY_PATH}/voice`)
    revalidatePath('/')
    return res
  })
}
