// SwiftDU's 2026 Christmas campaign, in Nigerian (West Africa) time.
// Keep the normal logo from midnight on January 2, 2027 (WAT).
export const CHRISTMAS_LOGO_START = Date.parse('2026-12-01T00:00:00+01:00')
export const CHRISTMAS_LOGO_END = Date.parse('2027-01-02T00:00:00+01:00')

export const STANDARD_LOGO = '/logo.png?v=swiftdu-symbol-v1'
export const CHRISTMAS_LOGO = '/logo-christmas.gif'
export const CHRISTMAS_STATIC_LOGO = '/logo-christmas.png'

export function isChristmasLogoActive(now = Date.now()) {
  return now >= CHRISTMAS_LOGO_START && now < CHRISTMAS_LOGO_END
}

export function getSwiftDULogo(now = Date.now(), reducedMotion = false) {
  if (!isChristmasLogoActive(now)) return STANDARD_LOGO
  return reducedMotion ? CHRISTMAS_STATIC_LOGO : CHRISTMAS_LOGO
}
