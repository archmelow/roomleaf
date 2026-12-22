// Just enough of a SyncTeX reader for "jump to PDF" and "jump to code".
import { gunzipSync } from 'fflate'

const SP_PER_BP = 65781.76 // scaled points in one PDF point

export function parseSyncTex(gz) {
  const lines = new TextDecoder().decode(gunzipSync(gz)).split('\n')
  const inputs = new Map() // tag -> project path
  const records = [] // {page, tag, line, x, y, w, h, d}
  let page = 0
  let unit = 1
  let magnification = 1000
  for (const line of lines) {
    const kind = line[0]
    if (line.startsWith('Input:')) {
      const [, tag, path] = line.match(/^Input:(\d+):(.*)$/) || []
      if (tag) inputs.set(Number(tag), projectPath(path))
    } else if (line.startsWith('Unit:')) unit = Number(line.slice(5))
    else if (line.startsWith('Magnification:')) magnification = Number(line.slice(14))
    else if (kind === '{') page = Number(line.slice(1))
    else if ('[(hvxkg$'.includes(kind) && kind) {
      const m = line.match(/^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/)
      if (!m) continue
      const scale = (unit * magnification) / 1000 / SP_PER_BP
      const [x, y, w, h, d] = m.slice(3).map(n => Number(n || 0) * scale)
      // The origin of SyncTeX coordinates is one inch in from the top left.
      records.push({ kind, page, tag: Number(m[1]), line: Number(m[2]), x, y, w, h, d })
    }
  }
  return { inputs, records }
}

function projectPath(path) {
  return path.replace(/^.*\/project_dir\//, '').replace(/^(\.\/)+/, '').replace(/\/\.\//g, '/')
}

const isBox = r => r.kind === '(' || r.kind === 'h'

export function syncToPdf({ inputs, records }, file, line) {
  const wanted = projectPath(file)
  const tags = new Set([...inputs].filter(([, path]) => path === wanted).map(([tag]) => tag))
  const inFile = records.filter(r => tags.has(r.tag))
  if (!inFile.length) return []
  // The closest typeset line at or after the cursor, else the closest before.
  const lines = [...new Set(inFile.map(r => r.line))].sort((a, b) => a - b)
  const target = lines.find(l => l >= line) ?? lines.at(-1)
  const hits = inFile.filter(r => r.line === target)
  // Highlight the text line boxes that contain the hits.
  const out = new Map()
  for (const hit of hits) {
    const box = isBox(hit) ? hit : records
      .filter(r => isBox(r) && r.page === hit.page && r.w > 0 && contains(r, hit.x, hit.y))
      .sort((a, b) => a.w * (a.h + a.d) - b.w * (b.h + b.d))[0]
    if (!box || box.h + box.d > 60) continue
    out.set(`${box.page}:${box.x.toFixed(1)}:${box.y.toFixed(1)}`, {
      page: box.page, h: box.x, v: box.y + box.d, width: box.w, height: box.h + box.d,
    })
  }
  const all = [...out.values()]
  return all.filter(b => b.page === all[0].page)
}

const contains = (r, x, y) => x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - r.h - 1 && y <= r.y + r.d + 1

export function syncToCode({ inputs, records }, page, x, y) {
  let best = null
  let bestDistance = Infinity
  for (const r of records) {
    // Points inside a line carry the source line; enclosing boxes carry the
    // line on which the paragraph ended.
    if (r.page !== page || '[v('.includes(r.kind) || !inputs.has(r.tag)) continue
    const path = inputs.get(r.tag)
    if (path.startsWith('/')) continue // a file of the TeX installation
    const distance = Math.abs(r.y - 3 - y) * 4 + Math.abs(r.x - x)
    if (distance < bestDistance) [best, bestDistance] = [r, distance]
  }
  return best && { file: inputs.get(best.tag), line: best.line, column: -1 }
}
