import test from 'node:test'
import assert from 'node:assert/strict'
import { dayTag, isWholePicture, missingSlots, newestTime } from './collect.mjs'

test('a cut-off picture is refused', () => {
  const jpg = Buffer.alloc(2000); jpg[0] = 0xff; jpg[1] = 0xd8
  assert.equal(isWholePicture(jpg), false)
  jpg[1998] = 0xff; jpg[1999] = 0xd9
  assert.equal(isWholePicture(jpg), true)
  assert.equal(isWholePicture(Buffer.from('<html>error</html>'.repeat(100))), false)
})
test('missing slots: newest first, only the last day, none twice', () => {
  const now = Date.UTC(2026, 0, 2, 12, 20), newest = Date.UTC(2026, 0, 2, 12)
  const s = missingSlots(newest, new Set([newest]), now)
  assert.equal(s[0], newest - 900_000)
  assert.ok(s.at(-1) > now - 86_400_000)
  assert.equal(s.length, 94)
})
test('the newest time is read from the right layer', () => {
  const xml = '<Layer><Name>a</Name><Dimension name="time" default="2026-01-01T00:00:00Z">2025-12-01T00:00:00Z/2026-01-01T00:00:00Z/PT15M</Dimension></Layer><Layer><Name>b</Name><Dimension name="time">2026-01-02T00:00:00Z</Dimension></Layer>'
  assert.equal(newestTime(xml, 'a'), Date.UTC(2026, 0, 1))
  assert.equal(newestTime(xml, 'b'), Date.UTC(2026, 0, 2))
  assert.equal(newestTime(xml, 'c'), null)
})
test('pictures are filed by UTC day', () => assert.equal(dayTag(Date.UTC(2026, 11, 27, 23, 59)), 'pictures-20261227'))
