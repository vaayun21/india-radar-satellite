# India satellite pictures

Fresh weather satellite pictures of India, collected every 15 minutes and kept
for a day (never fewer than the newest 60 of each kind), ready for a map or an animation. No key, no account, no server: one
small index file and plain picture files.

**Index:** `https://github.com/vaayun21/india-radar-satellite/releases/download/latest/index.json`

## What you get

| Key | Picture | Source | How its rows are spaced | Area |
|---|---|---|---|---|
| `vis` | Visible (dark at night) | India Meteorological Department (IMD), INSAT | Mercator, as printed | Asia sector, with printed frame |
| `ir1` | Infrared | IMD, INSAT | Mercator, as printed | Asia sector, with printed frame |
| `ctbt` | Cloud top temperature | IMD, INSAT | Mercator, as printed | Asia sector, with printed frame |
| `convection` | Convection, colour composite | EUMETSAT, Meteosat | Even steps of latitude (EPSG:4326) | 55–100° E, 5–40° N |
| `rain` | Rain rate, H SAF H63 | EUMETSAT, Meteosat | Even steps of latitude (EPSG:4326) | 55–100° E, 5–40° N |

## How to use it

1. Read `index.json`. Do this at most every five minutes. If it is not found, read `index-copy.json` beside it: one of the two is always there.
2. Choose a product and take the frames you need. Oldest comes first.
3. Download each frame from its `url`. A frame never changes, so keep it.
4. Check `bytes` and `sha256` before you show it.

```js
const index = await (await fetch(
  'https://github.com/vaayun21/india-radar-satellite/releases/download/latest/index.json',
)).json()
for (const frame of index.products.convection.frames) {
  console.log(new Date(frame.timeMs).toISOString(), frame.url)
}
```

GitHub sends no permission header for other web sites (CORS). A web page
must therefore fetch through its own server; apps and scripts can fetch directly.

### Index format (`satellite-pictures-1`)

| Field | Meaning |
|---|---|
| `updatedAtMs` | When the index was made, UTC milliseconds |
| `quiet.<key>` | Only there when a product has had no new picture for three hours: time of its newest one, or `null` |
| `products.<key>.title`, `credit` | Name, and the source you must credit |
| `products.<key>.projection`, `box` | How to place the picture |
| `frames[].timeMs` | Time of the frame, UTC milliseconds |
| `frames[].timeIs` | `scan time`, or `publisher file time` |
| `frames[].scanMs` | IMD pictures: start of the scan as printed on the picture, UTC milliseconds. `null` when the print is not clear, absent when it has not been read yet |
| `frames[].url`, `bytes`, `sha256` | Where it is, and how to check it |
| `frames[].small` | A small version (at most 1000 pixels, WebP) of the same picture, for playing a day as an animation. It has its own `url`, `bytes` and `sha256`, and covers exactly the same area. Absent when it could not be made yet |

### Read this about times

For IMD pictures `timeMs` is the publisher's **file time**. It was 35 to 85 minutes
later than the start of the scan when measured (December 2026). The true scan
time is printed in the picture's header and given as `scanMs`. Show that one to people, and put
pictures in order by it. IMD sometimes publishes one scan twice; the older copy leaves the index. For the EUMETSAT pictures `timeMs` is the scan time.

## What about radar?

IMD's radar pictures are not collected here. IMD's web site does not answer
GitHub's computers, and this project does not work around that. Radar pictures
can be read directly from [IMD](https://mausam.imd.gov.in) where it answers.

## Run your own copy

1. Fork the repository and switch on Actions.
2. Start the job `collect` once by hand. After that it runs by itself.

`node collect.mjs --dry-run` fetches everything into `out/` without publishing.
`node --test` runs the tests. It needs Node 22 and no packages.

GitHub often starts scheduled jobs late. If you need steady timing, start the
job from an outside timer (`workflow_dispatch`).

The job never publishes half a picture, writes the index last, and removes
days that are over. A run that cannot reach a source keeps the older pictures.

## Sources, credit and terms

- **Source: India Meteorological Department (IMD)**, Ministry of Earth Sciences, Government of India: `vis`, `ir1`, `ctbt`.
- **Source: EUMETSAT** and its H SAF: `convection`, `rain`. Copyright EUMETSAT.

The pictures belong to their publishers, not to this project. IMD's terms of
reuse could not be found; check with the publishers before any commercial use.
If you are a publisher and want something removed, open an issue: it will be
taken down.

This project is not connected with IMD or EUMETSAT.

## Licence

The code is under the [MIT licence](LICENSE); `printed-time.mjs` also contains the parts named in [THIRD-PARTY.md](THIRD-PARTY.md). The licence does not cover the pictures.

## Not for safety decisions

Pictures can be late, missing or wrong. Use the official services for any
decision on which safety depends.
