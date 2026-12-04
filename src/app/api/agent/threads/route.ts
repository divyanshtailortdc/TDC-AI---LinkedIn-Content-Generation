import { db } from '@/db'
import { findOwnedAccount } from '@/lib/ownership'
import { getSessionUser } from '@/lib/session'
import { createThreadForActor, listThreadsForActor } from '@/lib/agent/threads'
import { isUuid } from '@/lib/ids'
import { z } from 'zod'

const noStore = { 'Cache-Control': 'private, no-store' }

const CreateThreadBody = z.object({
  accountId: z.string().uuid(),
  title: z.string().max(120).optional()
})

export async function GET(request: Request) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const accountId = url.searchParams.get('accountId')
  if (!accountId || !isUuid(accountId)) {
    return Response.json(
      { error: 'Valid accountId query parameter is required.' },
      { status: 400 }
    )
  }

  const owned = await findOwnedAccount(db, user.id, accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  const threads = await listThreadsForActor(user.id, owned.id)
  return Response.json({ threads }, { headers: noStore })
}

export async function POST(request: Request) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const parsed = CreateThreadBody.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: 'Invalid request body.' },
      { status: 400 }
    )
  }

  const owned = await findOwnedAccount(db, user.id, parsed.data.accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  const thread = await createThreadForActor(
    user.id,
    owned.id,
    parsed.data.title
  )
  return Response.json({ thread }, { status: 201, headers: noStore })
}
