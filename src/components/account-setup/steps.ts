import { IDENTITY_PATH } from '@/lib/identity-path'
import {
  BookOpen,
  Mic,
  Play,
  SlidersHorizontal,
  Sparkles,
  Target,
  User,
  type LucideIcon
} from 'lucide-react'

/**
 * The account setup steps, in order: who is writing, how, and what for. The
 * schedule has a page of its own in the sidebar.
 */
export type SetupStep = {
  key: string
  label: string
  /** Path under IDENTITY_PATH; empty for the first step. */
  path: string
  icon: LucideIcon
  title: string
  description: string
  optional?: boolean
  /** Its `data-tour` anchor for the getting-started tour. */
  tour?: string
}

export const SETUP_STEPS: SetupStep[] = [
  {
    key: 'profile',
    label: 'Profile',
    path: '',
    icon: User,
    title: 'Profile',
    description: 'Tell us about you or your business.'
  },
  {
    key: 'voice',
    label: 'Voice',
    path: '/voice',
    icon: Mic,
    title: 'Voice',
    description: 'How your posts should sound.'
  },
  {
    key: 'knowledge',
    label: 'Knowledge',
    path: '/knowledge',
    icon: BookOpen,
    title: 'Knowledge',
    description: 'Sources your posts can take facts from.'
  },
  {
    key: 'goals',
    label: 'Goals',
    path: '/goals',
    icon: Target,
    title: 'Goals',
    description:
      'What your posts should achieve. Pick goals for each run; ideas are written only for the goals you pick.',
    tour: 'nav-goals'
  },
  {
    key: 'preferences',
    label: 'Preferences',
    path: '/preferences',
    icon: SlidersHorizontal,
    title: 'Preferences',
    description: 'What gets written, how it sounds, and what to avoid.'
  },
  {
    key: 'skills',
    label: 'Skills',
    path: '/skills',
    icon: Sparkles,
    title: 'Skills',
    description:
      'Your own rules for the AI: pick them when you write or regenerate, or keep them always on.',
    optional: true
  },
  {
    key: 'runs',
    label: 'Runs',
    path: '/runs',
    icon: Play,
    title: 'Runs',
    description: 'Start a run and follow its progress.'
  }
]

/** Which step a pathname belongs to; falls back to the first step. */
export function getStepIndex(pathname: string): number {
  const base = IDENTITY_PATH
  const index = SETUP_STEPS.findIndex(
    step =>
      step.path !== '' &&
      (pathname === base + step.path ||
        pathname.startsWith(`${base}${step.path}/`))
  )
  return index === -1 ? 0 : index
}
