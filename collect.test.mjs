import test from 'node:test'
import assert from 'node:assert/strict'
import { dayTag, isWholePicture, missingSlots, newestTime, quietProducts, smallAsset, plausibleScan, framesToKeep } from './collect.mjs'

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

const H = 3_600_000
const at = Date.UTC(2026, 11, 28, 12)
const index = (ages, quiet) => ({
  products: Object.fromEntries(Object.entries(ages).map(([k, h]) => [k, { title: k, frames: h === null ? [] : [{ timeMs: at - 20 * H }, { timeMs: at - h * H }] }])),
  ...(quiet ? { quiet } : {}),
})
test('a product without a new picture for three hours is named, the others are not', () => {
  const r = quietProducts(index({ vis: 0.5, rain: 3.2, ir1: 3 }), {}, at)
  assert.deepEqual(r.quiet, { rain: at - 3.2 * H })
  assert.deepEqual(r.fresh, ['rain'])
})
test('one outage turns one run red: the next run knows it already', () => {
  const now = index({ vis: 0.5, rain: 3.5 })
  assert.deepEqual(quietProducts(now, index({}, { rain: at - 3.5 * H }), at).fresh, [])
  assert.deepEqual(quietProducts(now, index({}, { rain: at - 3.5 * H }), at).quiet, { rain: at - 3.5 * H })
})
test('a source that came back and stopped again counts as a new outage', () => {
  assert.deepEqual(quietProducts(index({ rain: 3.5 }), index({}, { rain: at - 30 * H }), at).fresh, ['rain'])
})
test('a product with no picture left stays known, also when it never had one', () => {
  assert.deepEqual(quietProducts(index({ rain: null }), index({}, { rain: at - 25 * H }), at), { quiet: { rain: at - 25 * H }, fresh: [] })
  assert.deepEqual(quietProducts(index({ rain: null }), {}, at), { quiet: { rain: null }, fresh: ['rain'] })
  assert.deepEqual(quietProducts(index({ rain: null }), index({}, { rain: null }), at).fresh, [])
})
test('the small version is named after its picture', () => {
  assert.equal(smallAsset('vis-20261228T1935Z.jpg'), 'vis-20261228T1935Z-small.webp')
  assert.equal(smallAsset('rain-20261228T1930Z.png'), 'rain-20261228T1930Z-small.webp')
})
test('at least 60 pictures stay, also when they are older than a day', () => {
  const now = Date.UTC(2026, 11, 30), many = Array.from({ length: 80 }, (_, i) => ({ timeMs: now - i * 1_800_000 }))
  const kept = framesToKeep(many, now)
  assert.equal(kept.length, 60)
  assert.equal(kept.at(-1).timeMs, now)
  assert.equal(framesToKeep(Array.from({ length: 200 }, (_, i) => ({ timeMs: now - i * 900_000 })), now).length, 96)
})

test('a printed time is used only when it can belong to the picture', () => {
  const file = Date.UTC(2026, 11, 29, 20, 59)
  assert.equal(plausibleScan(file - 74 * 60_000, file), file - 74 * 60_000)
  assert.equal(plausibleScan(file + 1, file), null)
  assert.equal(plausibleScan(file - 3 * 3_600_000, file), null)
  assert.equal(plausibleScan(null, file), null)
})

test('a scan that was published twice stays once, with its newer file', () => {
  const now = Date.UTC(2026, 11, 30), f = (min, scan) => ({ timeMs: now - min * 60_000, ...(scan === undefined ? {} : { scanMs: scan }) })
  const kept = framesToKeep([f(10, 5), f(20, 5), f(30, 4), f(40, null), f(50, null), f(60)], now)
  assert.deepEqual(kept.map(x => (now - x.timeMs) / 60_000), [60, 50, 40, 30, 10])
})
