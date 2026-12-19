/**
 * Lightweight copyright line and signed-in app shell footer. Kept separate
 * from `site-footer.tsx` so the app layout does not pull marketing logos,
 * platform marks, or doc navigation into its module graph.
 */

/** The product's name and credit, shared by every footer. */
export function FooterCopyright({ className = '' }: { className?: string }) {
  return (
    <p className={className}>
      TDC Content Engine &copy; {new Date().getFullYear()} Created by The
      Developer Company
    </p>
  )
}

/**
 * Slim centered footer bar at the bottom of the signed-in app shell. Desktop
 * only: on a phone it would take a strip of every screen's height for good.
 */
export function AppFooter() {
  return (
    <footer className="border-border bg-surface text-muted hidden shrink-0 border-t px-4 py-2 text-center text-xs lg:block">
      <FooterCopyright />
    </footer>
  )
}
