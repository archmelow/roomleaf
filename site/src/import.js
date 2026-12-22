// Turns a set of files (an uploaded zip, a local folder) into a new room,
// following what Overleaf's server does with an uploaded project.
import { ref, get, set, update } from 'firebase/database'
import { unzipSync } from 'fflate'
import { newCode } from './connect.js'
import { RoomStore } from './room-store.js'

export const TEXT_EXTENSIONS = new Set([
  'tex', 'latex', 'sty', 'cls', 'bst', 'bib', 'bibtex', 'txt', 'tikz', 'mtx',
  'rtex', 'md', 'asy', 'lbx', 'bbx', 'cbx', 'm', 'lco', 'dtx', 'ins', 'ist',
  'def', 'clo', 'ldf', 'rmd', 'lua', 'gv', 'mf', 'yml', 'yaml', 'lhs', 'mk',
  'xmpdata', 'cfg', 'rnw', 'ltx', 'inc', 'bbl',
])
const extension = name => name.split('.').pop().toLowerCase()

// The file as text, or null when it has to be stored as it is.
export function asText(name, bytes) {
  if (!TEXT_EXTENSIONS.has(extension(name)) && !/^(latexmkrc|\.latexmkrc|makefile)$/i.test(name)) return null
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return s.includes('\u0000') ? null : s.replace(/\r\n?/g, '\n')
  } catch {
    return new TextDecoder('windows-1252').decode(bytes).replace(/\r\n?/g, '\n')
  }
}

const IGNORED = [
  /(^|\/)(__MACOSX|\.git|\.texpadtmp|\.R|\.venv|venv|node_modules)(\/|$)/, /(^|\/)\.(?!latexmkrc$)[^/]*$/, /(^|\/)(Thumbs\.db|desktop\.ini)$/i,
  /\.(dvi|aux|log|toc|out|pdfsync|synctex|synctex\(busy\)|fdb_latexmk|fls|nlo|ind|glo|gls|glg|blg|doc|docx|gz|swp)$/i,
]

// {path: bytes} -> the files that matter, without folders wrapped around them.
export function tidy(files) {
  let paths = Object.keys(files)
    .filter(p => !p.endsWith('/') && !p.split('/').includes('..') && !IGNORED.some(r => r.test(p)))
  let prefix = ''
  for (;;) {
    const first = paths[0]?.slice(prefix.length).split('/')
    if (!first || first.length < 2 || !paths.every(p => p.startsWith(`${prefix}${first[0]}/`))) break
    prefix += `${first[0]}/`
  }
  const hasBib = paths.some(p => /\.bib$/i.test(p))
  paths = paths.filter(p => !(hasBib && /\.bbl$/i.test(p))) // a stale copy of what BibTeX makes
  return Object.fromEntries(paths.map(p => [p.slice(prefix.length), files[p]]))
}

export function findRoot(texts) {
  const depth = p => p.split('/').length
  const candidates = Object.keys(texts).filter(p => /\.(tex|ltx|rtex|rnw)$/i.test(p))
    .sort((a, b) => depth(a) - depth(b) || /(^|\/)main\.tex$/i.test(b) - /(^|\/)main\.tex$/i.test(a) ||
      /rebuttal|supp/i.test(a) - /rebuttal|supp/i.test(b) || texts[a].length - texts[b].length || (a < b ? -1 : 1))
  return candidates.find(p => /^\s*\\documentclass/m.test(texts[p])) || candidates[0]
}

export function findTitle(tex = '') {
  const title = tex.replace(/(^|[^\\])%.*$/gm, '$1').match(/\\title\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/)?.[1]
  return title?.replace(/\\LaTeX(\{\}|\\)?/g, 'LaTeX').replace(/\\(vspace|hspace|thanks|footnote)\*?\{[^{}]*\}/g, ' ').replace(/\\\\(\[[^\]]*\])?/g, ' ')
    .replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/\\(.)/g, '$1').replace(/[{}~]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150)
}

export const unzip = bytes => tidy(unzipSync(bytes))

// Creates the room. `name` wins over the paper's own title, which wins over `fallback`.
export async function createRoom(db, { files, name, fallback = 'Untitled', code = newCode(), onProgress = () => {} }) {
  const texts = {}
  for (const [p, bytes] of Object.entries(files)) {
    const s = asText(p.split('/').pop(), bytes)
    if (s !== null) texts[p] = s
  }
  const root = findRoot(texts)
  if (!root) throw new Error('.tex 파일이 없습니다')
  const program = texts[root].match(/^%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(pdflatex|xelatex|lualatex)/im)?.[1].toLowerCase()
  const meta = { name: name || findTitle(texts[root]) || fallback, compiler: program || 'pdflatex', created: Date.now() }
  await set(ref(db, `index/${code}`), { created: meta.created })
  await set(ref(db, `rooms/${code}/meta`), meta)
  const store = new RoomStore(db, code)
  const folders = new Map([['', 'root']])
  for (const p of Object.keys(files)) {
    const parts = p.split('/').slice(0, -1)
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join('/')
      if (!folders.has(at)) folders.set(at, await store.addFolder(parts[i - 1], folders.get(parts.slice(0, i - 1).join('/'))))
    }
  }
  const waiting = Object.keys(files), total = waiting.length
  let done = 0
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let p; (p = waiting.shift());) {
      const at = p.lastIndexOf('/'), parent = folders.get(p.slice(0, Math.max(at, 0))), base = p.slice(at + 1)
      if (texts[p] === undefined) await store.addFile(base, parent, files[p])
      else {
        const id = await store.addDoc(base, parent, texts[p])
        if (p === root) await store.updateMeta({ rootDoc: id })
      }
      onProgress(++done, total)
    }
  }))
  return { code, root, total, ...meta }
}

export const deleteRoom = (db, code) => update(ref(db), { [`rooms/${code}`]: null, [`index/${code}`]: null })

// A room under a new code. Everything but the traces of people being in it.
export async function copyRoom(db, code, { name } = {}) {
  const { blobs, presence, agent, last, pdfs, chat, ...rest } = (await get(ref(db, `rooms/${code}`))).val()
  const next = newCode()
  const created = Date.now()
  if (name) rest.meta = { ...rest.meta, name, created, updated: created }
  await set(ref(db, `index/${next}`), { created })
  await set(ref(db, `rooms/${next}`), name ? rest : { ...rest, ...(chat ? { chat } : {}) })
  for (const [hash, blob] of Object.entries(blobs || {})) await set(ref(db, `rooms/${next}/blobs/${hash}`), blob)
  return { code: next, name: rest.meta.name }
}

// The code is the room's address, so giving it a new code means moving it.
export async function changeCode(db, code) {
  const { code: next } = await copyRoom(db, code)
  await deleteRoom(db, code)
  return next
}
