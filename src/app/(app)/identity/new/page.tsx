import type { Metadata } from 'next'
import { CreateIdentity } from '../create-identity'

export const metadata: Metadata = { title: 'New identity' }

/**
 * Creates another identity (a separate persona, a brand): the same three
 * steps as the first one, and it becomes the active identity once saved.
 */
export default function NewIdentityPage() {
  return <CreateIdentity another />
}
