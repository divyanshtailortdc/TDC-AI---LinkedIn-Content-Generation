'use server'

import { requireUser } from '@/lib/session'
import {
  cancelPublicationForActor,
  deletePostFromPlatformForActor,
  getPostPublicationForActor,
  publishPostNowForActor,
  schedulePostForActor,
  type PublishOptions,
  type PublishResult
} from '@/lib/services/publishing'
import type { PublicationSummary } from '@/lib/publishing/engine'

export async function publishPostNow(
  draftId: string,
  options: PublishOptions = {}
): Promise<PublishResult> {
  const user = await requireUser()
  return publishPostNowForActor({ userId: user.id }, draftId, options)
}

export async function schedulePostPublication(
  draftId: string,
  at: string,
  options: PublishOptions = {}
): Promise<PublishResult> {
  const user = await requireUser()
  return schedulePostForActor({ userId: user.id }, draftId, at, options)
}

export async function cancelPostPublication(
  publicationId: string
): Promise<PublishResult> {
  const user = await requireUser()
  return cancelPublicationForActor({ userId: user.id }, publicationId)
}

export async function deletePostFromPlatform(
  publicationId: string
): Promise<PublishResult> {
  const user = await requireUser()
  return deletePostFromPlatformForActor({ userId: user.id }, publicationId)
}

export async function getPostPublication(
  draftId: string
): Promise<PublicationSummary | null> {
  const user = await requireUser()
  return getPostPublicationForActor({ userId: user.id }, draftId)
}
