import { db } from '@/db'
import { findOwnedAccount } from '@/lib/ownership'
import { getSessionUser } from '@/lib/session'
import {
  AgentThreadNotFoundError,
  archiveThreadForActor,
  getThreadWithMessagesForActor
} from '@/lib/agent/threads'
import { isUuid } from '@/lib/ids'

const noStore = { 'Cache-Control': 'private, no-store' }

export async function GET(
  request: Request,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { threadId } = await params
  const url = new URL(request.url)
  const accountId = url.searchParams.get('accountId')
  if (!isUuid(threadId) || !accountId || !isUuid(accountId)) {
    return Response.json(
      { error: 'Valid threadId and accountId are required.' },
      { status: 400 }
    )
  }

  const owned = await findOwnedAccount(db, user.id, accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  try {
    const data = await getThreadWithMessagesForActor(threadId, user.id, owned.id)
    return Response.json(
      {
        thread: data.thread,
        messages: data.uiMessages,
        pendingApprovals: data.pendingApprovals
      },
      { headers: noStore }
    )
  } catch (err) {
    if (err instanceof AgentThreadNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 })
    }
    throw err
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { threadId } = await params
  const url = new URL(request.url)
  const accountId = url.searchParams.get('accountId')
  if (!isUuid(threadId) || !accountId || !isUuid(accountId)) {
    return Response.json(
      { error: 'Valid threadId and accountId are required.' },
      { status: 400 }
    )
  }

  const owned = await findOwnedAccount(db, user.id, accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  try {
    await archiveThreadForActor(threadId, user.id, owned.id)
    return Response.json({ archived: true }, { headers: noStore })
  } catch (err) {
    if (err instanceof AgentThreadNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 })
    }
    throw err
  }
}
