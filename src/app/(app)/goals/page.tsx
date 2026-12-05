import { GOALS_PATH } from '@/lib/identity-path'
import { redirect } from 'next/navigation'

/** Goals are a step of account setup now; keep old links working. */
export default function GoalsPage() {
  redirect(GOALS_PATH)
}
