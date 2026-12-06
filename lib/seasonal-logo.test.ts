import assert from 'node:assert/strict'
import test from 'node:test'
import { CHRISTMAS_LOGO, CHRISTMAS_STATIC_LOGO, STANDARD_LOGO, getSwiftDULogo } from './seasonal-logo'

test('Christmas branding begins on December 1 and ends at midnight January 2 WAT', () => {
  const logo = (date: string) => getSwiftDULogo(Date.parse(date))
  assert.equal(logo('2026-11-30T23:59:59.999+01:00'), STANDARD_LOGO)
  assert.equal(logo('2026-12-01T00:00:00+01:00'), CHRISTMAS_LOGO)
  assert.equal(logo('2026-12-31T23:59:59+01:00'), CHRISTMAS_LOGO)
  assert.equal(logo('2027-01-01T23:59:59.999+01:00'), CHRISTMAS_LOGO)
  assert.equal(logo('2027-01-02T00:00:00+01:00'), STANDARD_LOGO)
  assert.equal(logo('2027-12-01T00:00:00+01:00'), STANDARD_LOGO)
})

test('reduced motion uses static Christmas artwork only during the campaign', () => {
  assert.equal(getSwiftDULogo(Date.parse('2026-12-15T12:00:00+01:00'), true), CHRISTMAS_STATIC_LOGO)
  assert.equal(getSwiftDULogo(Date.parse('2027-01-02T00:00:00+01:00'), true), STANDARD_LOGO)
})
