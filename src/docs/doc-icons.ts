import {
  BookOpen,
  CalendarClock,
  CircleHelp,
  FileText,
  Gauge,
  GraduationCap,
  Images,
  LayoutDashboard,
  Library,
  Lightbulb,
  ListChecks,
  Mail,
  MessageSquareQuote,
  MessageSquareText,
  Newspaper,
  Palette,
  PenLine,
  Play,
  Plug,
  Rocket,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SunMoon,
  Target,
  TrendingUp,
  UserRound,
  Users,
  Wrench,
  type LucideIcon
} from 'lucide-react'

/**
 * The icons a help page can name: in the docs sidebar (DocNavItem.icon) and
 * on cards in the pages (`icon="rocket"`). A name, so nav.ts stays plain data.
 */
export const DOC_ICONS = {
  book: BookOpen,
  rocket: Rocket,
  dashboard: LayoutDashboard,
  users: Users,
  user: UserRound,
  voice: MessageSquareQuote,
  library: Library,
  sliders: SlidersHorizontal,
  play: Play,
  target: Target,
  lightbulb: Lightbulb,
  palette: Palette,
  newspaper: Newspaper,
  steps: ListChecks,
  post: FileText,
  social: MessageSquareText,
  send: Send,
  trending: TrendingUp,
  pen: PenLine,
  images: Images,
  calendar: CalendarClock,
  shield: ShieldCheck,
  plug: Plug,
  mail: Mail,
  theme: SunMoon,
  gauge: Gauge,
  wrench: Wrench,
  help: CircleHelp,
  sparkles: Sparkles,
  graduation: GraduationCap,
  skills: GraduationCap
} satisfies Record<string, LucideIcon>

export type DocIconName = keyof typeof DOC_ICONS

export function isDocIconName(name: unknown): name is DocIconName {
  return typeof name === 'string' && Object.hasOwn(DOC_ICONS, name)
}
