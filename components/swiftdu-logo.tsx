'use client'

import Image from 'next/image'
import { useSyncExternalStore } from 'react'
import { CHRISTMAS_LOGO, CHRISTMAS_LOGO_END, CHRISTMAS_LOGO_START, CHRISTMAS_STATIC_LOGO, STANDARD_LOGO, isChristmasLogoActive } from '@/lib/seasonal-logo'

function subscribe(notify: () => void) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    clearTimeout(timeout)
    notify()
    const now = Date.now()
    const next = now < CHRISTMAS_LOGO_START ? CHRISTMAS_LOGO_START : now < CHRISTMAS_LOGO_END ? CHRISTMAS_LOGO_END : null
    if (next !== null) {
      // Browsers clamp longer timeouts. Recheck at the boundary, even on long-lived pages.
      timeout = setTimeout(schedule, Math.min(2_147_000_000, Math.max(1, next - now)))
    }
  }
  schedule()
  window.addEventListener('pageshow', schedule)
  document.addEventListener('visibilitychange', schedule)
  return () => {
    clearTimeout(timeout)
    window.removeEventListener('pageshow', schedule)
    document.removeEventListener('visibilitychange', schedule)
  }
}

// Static Next.js HTML can be cached across seasons. Use a stable server snapshot
// and resolve the current campaign at hydration, rather than freezing a build date.
const serverSnapshot = () => false

export function SwiftDULogo({ className, priority = false }: { className?: string; priority?: boolean }) {
  const festive = useSyncExternalStore(subscribe, () => isChristmasLogoActive(), serverSnapshot)
  return (
    <picture className="contents">
      {festive && <source media="(prefers-reduced-motion: reduce)" srcSet={CHRISTMAS_STATIC_LOGO} />}
      <Image
        src={festive ? CHRISTMAS_LOGO : STANDARD_LOGO}
        alt="SwiftDU"
        width={festive ? 480 : 512}
        height={festive ? 226 : 512}
        unoptimized
        priority={priority}
        className={className}
      />
    </picture>
  )
}
