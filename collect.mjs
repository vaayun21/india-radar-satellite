// Collects public weather satellite pictures of India and keeps the last day as
// GitHub release files, with one index that lists them. Node 22, no packages.
//
//   node collect.mjs            collect and publish (needs GITHUB_REPOSITORY and GH_TOKEN)
//   node collect.mjs --dry-run  collect into ./out only
import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { printedTimeMs } from './printed-time.mjs'

const HOUR = 3_600_000
const KEEP_MS = 24 * HOUR
const SLOT_MS = 15 * 60_000
const MAX_SLOTS_PER_RUN = 12
const QUIET_MS = 3 * HOUR
const KEEP_AT_LEAST = 60
const SMALL_EDGE = 1000
const MAX_SMALL_PER_RUN = 80
const MAX_READ_PER_RUN = 90
const DRY = process.argv.includes('--dry-run')
const REPO = process.env.GITHUB_REPOSITORY ?? ''
const OUT = 'out'
const AGENT = 'india-radar-satellite collector (public GitHub Actions job)'

const IMD_DIR = 'https://rsmcnewdelhi.imd.gov.in/images/satelliteImage'
const IMD_CREDIT = 'India Meteorological Department'
const EUM_WMS = 'https://view.eumetsat.int/geoserver/wms'
const EUM_CREDIT = 'EUMETSAT'
const EUM_BOX = { west: 55, south: 5, east: 100, north: 40 }

/** What is collected. The names on the left are the keys in index.json. */
export const PRODUCTS = {
  vis: { title: 'Visible', kind: 'imd', file: '3Dasiasec_vis.jpg' },
  ir1: { title: 'Infrared', kind: 'imd', file: '3Dasiasec_ir1.jpg' },
  ctbt: { title: 'Cloud top temperature', kind: 'imd', file: '3Dasiasec_ctbt.jpg' },
  convection: { title: 'Convection', kind: 'eumetsat', layer: 'msg_iodc:rgb_convection' },
  rain: { title: 'Rain rate', kind: 'eumetsat', layer: 'msg_iodc:h63' },
}

/** The last 24 hours, and never fewer than the newest 60 pictures of a product. A scan published twice stays once. */
export function framesToKeep(frames, nowMs) {
  const seen = new Set()
  const newest = [...frames].sort((a, b) => b.timeMs - a.timeMs)
    .filter(f => !(f.scanMs > 0) || (!seen.has(f.scanMs) && seen.add(f.scanMs)))
  return newest.filter((f, i) => i < KEEP_AT_LEAST || f.timeMs > nowMs - KEEP_MS).reverse()
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** A picture that was cut off on the way must never be published. */
export function isWholePicture(b) {
  const n = b.length
  if (n < 1000) return false
  if (b[0] === 0xff && b[1] === 0xd8) return b.subarray(Math.max(0, n - 64)).lastIndexOf(Buffer.from([0xff, 0xd9])) >= 0
  if (b[0] === 0x89 && b[1] === 0x50) return b.subarray(n - 12).includes(Buffer.from('IEND'))
  return false
}

async function get(url, seconds = 60) {
  const res = await fetch(url, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(seconds * 1000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { bytes: Buffer.from(await res.arrayBuffer()), modifiedMs: Date.parse(res.headers.get('last-modified') ?? '') }
}

const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 13)
export const dayTag = ms => `pictures-${new Date(ms).toISOString().slice(0, 10).replace(/-/g, '')}`

/** The time slots the service offers for one layer: every 15 minutes, newest first. */
export function missingSlots(newestMs, have, nowMs) {
  const out = []
  for (let t = newestMs; t > nowMs - KEEP_MS; t -= SLOT_MS) if (!have.has(t)) out.push(t)
  return out
}

/** Newest picture time the service states for a layer. */
export function newestTime(xml, layer) {
  const at = xml.indexOf(`<Name>${layer}</Name>`)
  if (at < 0) return null
  const part = xml.slice(at, xml.indexOf('</Layer>', at))
  const dim = part.match(/<Dimension\b([^>]*name=["']time["'][^>]*)>([\s\S]*?)<\/Dimension>/i)
  if (!dim) return null
  const texts = [dim[1].match(/default=["']([^"']+)["']/i)?.[1], ...dim[2].split(/[,/]/)]
  const times = texts.map(t => Date.parse((t ?? '').trim())).filter(t => t > 0)
  return times.length ? Math.max(...times) : null
}

/**
 * Products whose newest picture is more than three hours old: { quiet: {key: time of the newest picture}, fresh }.
 * `fresh` holds only those the index before did not name yet, so one outage turns one run red, not one every
 * 15 minutes. A product with no picture left keeps the last time that was known; null when there never was one.
 */
export function quietProducts(index, before, nowMs) {
  const known = before?.quiet ?? {}
  const quiet = {}
  for (const [key, p] of Object.entries(index.products)) {
    const newest = p.frames.length ? Math.max(...p.frames.map(f => f.timeMs)) : known[key] ?? null
    if (newest === null || nowMs - newest > QUIET_MS) quiet[key] = newest
  }
  return { quiet, fresh: Object.keys(quiet).filter(k => !(k in known) || known[k] !== quiet[k]) }
}

function pictureUrl(layer, ms) {
  const q = new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetMap', layers: layer, styles: '',
    bbox: [EUM_BOX.south, EUM_BOX.west, EUM_BOX.north, EUM_BOX.east].join(','),
    width: '720', height: '560', crs: 'EPSG:4326', format: 'image/png', time: new Date(ms).toISOString(),
  })
  return `${EUM_WMS}?${q}`
}

function addFrame(frames, key, ms, bytes, ext, extra) {
  const hash = sha256(bytes)
  if (frames.some(f => f.sha256 === hash)) return null
  const asset = `${key}-${stamp(ms)}Z.${ext}`
  if (frames.some(f => f.asset === asset)) return null
  const tag = dayTag(ms)
  const frame = {
    timeMs: ms, ...extra, asset, tag, bytes: bytes.length, sha256: hash,
    url: `https://github.com/${REPO}/releases/download/${tag}/${asset}`,
  }
  writeFileSync(`${OUT}/${asset}`, bytes)
  frames.push(frame)
  return frame
}

/** The small version of a picture is for playing a day as an animation; it covers exactly the same area. */
export const smallAsset = asset => asset.replace(/\.(jpg|png)$/, '-small.webp')

/** Makes the small versions that are missing, newest first. Returns [frame, small] pairs; the frame is not changed. */
async function makeSmall(index, problems) {
  const todo = Object.values(index.products).flatMap(p => p.frames).filter(f => !f.small)
    .sort((a, b) => b.timeMs - a.timeMs).slice(0, MAX_SMALL_PER_RUN)
  const made = []
  const one = async () => {
    for (let f = todo.shift(); f; f = todo.shift()) {
      const asset = smallAsset(f.asset)
      try {
        const from = await fullPicture(f), to = `${OUT}/${asset}`
        await promisify(execFile)('convert', [from, '-resize', `${SMALL_EDGE}x${SMALL_EDGE}>`, '-strip', '-quality', '78', to])
        const bytes = readFileSync(to)
        if (statSync(to).size < 500) throw new Error('small picture is empty')
        made.push([f, { asset, bytes: bytes.length, sha256: sha256(bytes), url: `https://github.com/${REPO}/releases/download/${f.tag}/${asset}` }])
      } catch (e) {
        problems.push(`small ${f.asset}: ${e.message.split('\n')[0]}`)
      }
    }
  }
  await Promise.all([one(), one(), one(), one()])
  return made
}

/** The full picture on this computer: just collected, or fetched again and checked. */
async function fullPicture(f) {
  const from = `${OUT}/${f.asset}`
  if (!existsSync(from)) {
    const { bytes } = await get(f.url)
    if (sha256(bytes) !== f.sha256) throw new Error('stored picture differs')
    writeFileSync(from, bytes)
  }
  return from
}

/** A printed time that can belong to a picture: before its file time, by less than three hours. */
export const plausibleScan = (scanMs, fileMs) => scanMs !== null && scanMs <= fileMs && fileMs - scanMs < 3 * HOUR ? scanMs : null

/** Reads the printed scan time of pictures that have only a file time, newest first. null: the print is not clear. */
async function readScanTimes(index, problems, nowMs) {
  const todo = Object.entries(index.products).filter(([key]) => PRODUCTS[key]?.kind === 'imd')
    .flatMap(([key, p]) => p.frames.filter(f => f.scanMs === undefined).map(f => [key, f]))
    .sort((a, b) => b[1].timeMs - a[1].timeMs).slice(0, MAX_READ_PER_RUN)
  let read = 0
  const one = async () => {
    for (let job = todo.shift(); job; job = todo.shift()) {
      const [key, f] = job
      try {
        f.scanMs = plausibleScan(await printedTimeMs(new Uint8Array(readFileSync(await fullPicture(f))), key, nowMs), f.timeMs)
        if (f.scanMs !== null) read++
      } catch (e) {
        problems.push(`scan time ${f.asset}: ${e.message.split('\n')[0]}`)
      }
    }
  }
  await Promise.all([one(), one(), one(), one()])
  return read
}

async function collect(index, nowMs) {
  const added = []
  const problems = []
  let caps = null
  const jobs = Object.entries(PRODUCTS).map(async ([key, p]) => {
    const old = index.products?.[key]?.frames ?? []
    const frames = framesToKeep(old, nowMs)
    try {
      if (p.kind === 'imd') {
        const { bytes, modifiedMs } = await get(`${IMD_DIR}/${p.file}`)
        if (!isWholePicture(bytes)) throw new Error('picture not complete')
        // A picture without a usable time is left out: its age could not be stated.
        if (!(modifiedMs > nowMs - KEEP_MS && modifiedMs < nowMs + 5 * 60_000)) throw new Error('no fresh file time')
        const f = addFrame(frames, key, modifiedMs, bytes, 'jpg', { timeIs: 'publisher file time' })
        if (f) added.push(f)
      } else {
        caps ??= get(`${EUM_WMS}?service=WMS&version=1.3.0&request=GetCapabilities`, 90).then(r => r.bytes.toString('utf8'))
        const newest = newestTime(await caps, p.layer)
        if (!newest) throw new Error('service states no picture time')
        const slots = missingSlots(newest, new Set(frames.map(f => f.timeMs)), nowMs).slice(0, MAX_SLOTS_PER_RUN)
        // Four at a time; the service needs several seconds for each.
        const one = async () => {
          for (let t = slots.shift(); t !== undefined; t = slots.shift()) {
            try {
              const { bytes } = await get(pictureUrl(p.layer, t), 90)
              if (!isWholePicture(bytes)) throw new Error('picture not complete')
              const f = addFrame(frames, key, t, bytes, 'png', { timeIs: 'scan time' })
              if (f) added.push(f)
            } catch (e) {
              problems.push(`${key} ${new Date(t).toISOString()}: ${e.message}`)
            }
          }
        }
        await Promise.all([one(), one(), one(), one()])
      }
    } catch (e) {
      problems.push(`${key}: ${e.message}`)
    }
    frames.sort((a, b) => a.timeMs - b.timeMs)
    return [key, {
      title: p.title,
      credit: p.kind === 'imd' ? IMD_CREDIT : EUM_CREDIT,
      ...(p.kind === 'eumetsat' ? { box: EUM_BOX, projection: 'EPSG:4326', width: 720, height: 560 } : { projection: 'Mercator, as printed' }),
      frames,
    }]
  })
  const products = Object.fromEntries(await Promise.all(jobs))
  return { index: { format: 'satellite-pictures-1', updatedAtMs: nowMs, keepHours: 24, products }, added, problems }
}

const gh = (...a) => execFileSync('gh', [...a, '-R', REPO], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const ghOk = (...a) => { try { gh(...a); return true } catch { return false } }

/**
 * Replacing a file deletes it first, and a reader who asks in between is told
 * "not found", for up to a minute. So a whole copy always stays readable, and
 * the main file is swapped by renaming, which takes a fraction of a second.
 */
function publishIndex() {
  copyFileSync(`${OUT}/index.json`, `${OUT}/index-copy.json`)
  copyFileSync(`${OUT}/index.json`, `${OUT}/index-next.json`)
  gh('release', 'upload', 'latest', '--clobber', `${OUT}/index-copy.json`)
  try {
    gh('release', 'upload', 'latest', '--clobber', `${OUT}/index-next.json`)
    const assets = JSON.parse(execFileSync('gh', ['api', `repos/${REPO}/releases/tags/latest`, '--jq', '.assets|map({id,name})'], { encoding: 'utf8' }))
    const id = name => assets.find(a => a.name === name)?.id
    const api = (...a) => execFileSync('gh', ['api', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const next = id('index-next.json')
    if (!next) throw new Error('the new index is not listed')
    if (id('index.json')) api('-X', 'DELETE', `repos/${REPO}/releases/assets/${id('index.json')}`)
    api('-X', 'PATCH', `repos/${REPO}/releases/assets/${next}`, '-f', 'name=index.json')
  } catch (error) {
    console.log('problem', 'index not swapped by renaming:', String(error.message).split('\n')[0])
    gh('release', 'upload', 'latest', '--clobber', `${OUT}/index.json`)
  }
}

/** Pictures first, index last, so the index never names a file that is not there. */
function publish(index, added, small, nowMs) {
  const byTag = Map.groupBy(added, f => f.tag)
  for (const [tag, frames] of byTag) {
    if (!ghOk('release', 'view', tag)) {
      gh('release', 'create', tag, '--title', `Pictures of ${tag.slice(9)}`, '--latest=false',
        '--notes', 'Satellite pictures of one day, UTC. Kept for about two days. Sources: India Meteorological Department; EUMETSAT.')
    }
    gh('release', 'upload', tag, '--clobber', ...frames.map(f => `${OUT}/${f.asset}`))
  }
  // A small version that could not be stored is left out of the index and made again next time.
  for (const [tag, pairs] of Map.groupBy(small, ([f]) => f.tag)) {
    if (ghOk('release', 'upload', tag, '--clobber', ...pairs.map(([, s]) => `${OUT}/${s.asset}`))) for (const [f, s] of pairs) f.small = s
    else console.log('problem', `small pictures of ${tag} not stored`)
  }
  writeFileSync(`${OUT}/index.json`, JSON.stringify(index))
  if (!ghOk('release', 'view', 'latest')) gh('release', 'create', 'latest', '--title', 'Index of the newest pictures', '--notes', 'index.json lists every picture of the last 24 hours.')
  publishIndex()
  // A day is deleted only when the index names none of its pictures any more.
  const oldest = dayTag(Math.min(nowMs - KEEP_MS, ...Object.values(index.products).flatMap(p => p.frames.map(f => f.timeMs))))
  const tags = JSON.parse(gh('release', 'list', '--limit', '50', '--json', 'tagName')).map(r => r.tagName)
  for (const t of tags) if (/^pictures-\d{8}$/.test(t) && t < oldest) gh('release', 'delete', t, '--cleanup-tag', '--yes')
}

function readIndex() {
  if (DRY) return {}
  // No index yet is a normal first run; any other failure must stop the run,
  // or the day already collected would be forgotten.
  const tags = JSON.parse(gh('release', 'list', '--limit', '50', '--json', 'tagName')).map(r => r.tagName)
  if (!tags.includes('latest')) return {}
  // The copy stands in when a run stopped between deleting and replacing the main file.
  const name = ghOk('release', 'download', 'latest', '--pattern', 'index.json', '--dir', OUT, '--clobber') ? 'index.json' : 'index-copy.json'
  if (name !== 'index.json') gh('release', 'download', 'latest', '--pattern', name, '--dir', OUT, '--clobber')
  return JSON.parse(readFileSync(`${OUT}/${name}`, 'utf8'))
}

if (process.argv[1]?.endsWith('collect.mjs')) {
  mkdirSync(OUT, { recursive: true })
  const nowMs = Date.now()
  const before = readIndex()
  const { index, added, problems } = await collect(before, nowMs)
  const { quiet, fresh } = quietProducts(index, before, nowMs)
  if (Object.keys(quiet).length) index.quiet = quiet
  const small = await makeSmall(index, problems)
  const read = await readScanTimes(index, problems, nowMs)
  for (const f of added) console.log('new', f.asset, f.bytes)
  console.log('small versions made', small.length, 'bytes', small.reduce((n, [, s]) => n + s.bytes, 0))
  console.log('scan times read', read)
  for (const p of problems) console.log('problem', p)
  if (DRY) writeFileSync(`${OUT}/index.json`, JSON.stringify(index, null, 1))
  else publish(index, added, small, nowMs)
  console.log(Object.entries(index.products).map(([k, p]) => `${k} ${p.frames.length}`).join(', '))
  for (const [k, ms] of Object.entries(quiet)) {
    console.log(`::warning::No new ${k} picture for more than three hours. Newest: ${ms === null ? 'none' : new Date(ms).toISOString()}`)
  }
  // Red once for each outage, after everything that did arrive is published.
  if (fresh.length || Object.values(index.products).every(p => p.frames.length === 0)) process.exit(1)
}
