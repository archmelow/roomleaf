// roomleaf CLI: lets Claude (or anyone with the code) work on a room as files.
import fs from 'node:fs'
import path from 'node:path'
import { initializeApp } from 'firebase/app'
import { getDatabase, connectDatabaseEmulator, ref, set, get, goOffline } from 'firebase/database'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import { RoomStore, newId, sha1 } from './room-store.js'
import { normaliseCode, newCode, prettyCode } from './connect.js'

const ROOT = 'root'
const isText = name => /\.(tex|latex|sty|cls|bst|bib|txt|tikz|md|bbx|cbx|lbx|def|cfg|ltx|inc)$|^latexmkrc$/i.test(name)
const SKIP = /^(\.|__MACOSX)|\.(aux|log|out|blg|fls|fdb_latexmk|synctex\.gz|toc)$/

function pathsOf(tree) {
  const out = new Map()
  for (const id of Object.keys(tree)) {
    const parts = []
    let at = id
    while (at !== ROOT && tree[at]) { parts.unshift(tree[at].name); at = tree[at].parent }
    if (at === ROOT) out.set(parts.join('/'), id)
  }
  return out
}

function localFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(e => {
    if (SKIP.test(e.name)) return []
    const p = rel ? `${rel}/${e.name}` : e.name
    return e.isDirectory() ? localFiles(dir, p) : [p]
  })
}

// Line-based edit script, so concurrent typing elsewhere in the file survives.
export function diffToOps(before, after) {
  const split = s => s.match(/[^\n]*\n|[^\n]+$/g) || []
  const a = split(before), b = split(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length, endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const n = endA - start, m = endB - start
  const chunks = []
  if (n * m <= 25e6) {
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
    let i = 0, j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) { chunks.push(['=', a[start + i]]); i++; j++ }
      else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) chunks.push(['+', b[start + j++]])
      else chunks.push(['-', a[start + i++]])
    }
  } else chunks.push(['-', a.slice(start, endA).join('')], ['+', b.slice(start, endB).join('')])
  const op = []
  let p = a.slice(0, start).join('').length
  for (const [kind, s] of chunks) {
    if (!s) continue
    if (kind === '=') { p += s.length; continue }
    const last = op.at(-1)
    if (kind === '+') {
      if (last?.i !== undefined && last.p + last.i.length === p) last.i += s
      else op.push({ p, i: s })
      p += s.length
    } else if (last?.d !== undefined && last.p === p) last.d += s
    else op.push({ p, d: s })
  }
  return op
}

async function pull(store, dir) {
  const tree = await store.getTree()
  const state = {}
  for (const [p, id] of pathsOf(tree)) {
    const e = tree[id], target = path.join(dir, p)
    if (!path.resolve(target).startsWith(path.resolve(dir) + path.sep)) throw new Error(`unsafe path ${p}`)
    if (e.type === 'folder') { fs.mkdirSync(target, { recursive: true }); continue }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (e.type === 'doc') {
      const session = store.doc(id)
      await session.ready
      fs.writeFileSync(target, session.text)
      state[p] = { id, v: session.version, text: session.text }
    } else {
      fs.writeFileSync(target, await store.getBlob(e.hash))
      state[p] = { id, hash: e.hash }
    }
  }
  fs.writeFileSync(path.join(dir, '.roomleaf.json'), JSON.stringify(state))
  console.log(`pulled ${Object.keys(state).length} files into ${dir}`)
}

// Sends local changes. Edits are made against the version that was pulled and
// merged with whatever collaborators typed since.
async function push(store, dir, { deleteMissing = false } = {}) {
  const stateFile = path.join(dir, '.roomleaf.json')
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile)) : {}
  const tree = await store.getTree()
  const paths = pathsOf(tree)
  const src = `cli.${newId().slice(0, 8)}`
  const folder = async rel => {
    let parent = ROOT, at = ''
    for (const name of rel === '.' ? [] : rel.split('/')) {
      at = at ? `${at}/${name}` : name
      if (!paths.has(at)) paths.set(at, await store.addFolder(name, parent))
      parent = paths.get(at)
    }
    return parent
  }
  const locals = localFiles(dir)
  for (const p of locals) {
    const bytes = fs.readFileSync(path.join(dir, p))
    const id = paths.get(p)
    if (isText(p)) {
      const now = bytes.toString('utf8').replace(/\r\n?/g, '\n')
      if (!id) { paths.set(p, await store.addDoc(path.basename(p), await folder(path.dirname(p)), now)); console.log('added', p); continue }
      const base = state[p]?.id === id ? state[p] : null
      if (base && base.text === now) continue
      const session = store.doc(id)
      await session.ready
      const op = diffToOps(base ? base.text : session.text, now)
      if (!op.length) continue
      await session.commit({ op, v: base ? base.v : session.version, src, uid: 'claude' })
      console.log('edited', p)
    } else {
      const u8 = new Uint8Array(bytes)
      const hash = await sha1(u8)
      if (id && tree[id]?.hash === hash) continue
      if (id) await store.removeEntities([id])
      await store.addFile(path.basename(p), await folder(path.dirname(p)), u8)
      console.log(id ? 'replaced' : 'added', p)
    }
  }
  if (deleteMissing) {
    const gone = Object.keys(state).filter(p => !locals.includes(p) && paths.get(p) === state[p].id)
    if (gone.length) await store.removeEntities(gone.map(p => paths.get(p)))
    gone.forEach(p => console.log('deleted', p))
  }
  await pull(store, dir)
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const config = JSON.parse(fs.readFileSync(process.env.ROOMLEAF_CONFIG || path.join(import.meta.dirname, 'config.json')))
  const app = initializeApp(config.firebase)
  const db = getDatabase(app)
  if (config.emulator) connectDatabaseEmulator(db, config.emulator.host, config.emulator.port, process.env.ROOMLEAF_ADMIN ? { mockUserToken: 'owner' } : {})
  else if (process.env.ROOMLEAF_ADMIN) await signInWithEmailAndPassword(getAuth(app), config.adminEmail, process.env.ROOMLEAF_ADMIN)
  const store = code => new RoomStore(db, normaliseCode(code))
  if (command === 'pull') await pull(store(args[0]), args[1])
  else if (command === 'push') await push(store(args[0]), args[1], { deleteMissing: args.includes('--delete') })
  else if (command === 'list') {
    for (const code of Object.keys((await get(ref(db, 'index'))).val() || {})) {
      console.log(prettyCode(code), (await store(code).getMeta())?.name)
    }
  } else if (command === 'create') { // create <name> [dir]
    const code = normaliseCode(args[2] || newCode())
    await set(ref(db, `index/${code}`), { created: Date.now() })
    await set(ref(db, `rooms/${code}/meta`), { name: args[0], compiler: 'pdflatex', created: Date.now() })
    if (args[1]) {
      await push(store(code), args[1])
      const id = pathsOf(await store(code).getTree()).get('main.tex')
      if (id) await store(code).updateMeta({ rootDoc: id })
    }
    console.log('room code:', prettyCode(code))
  } else console.log('usage: roomleaf pull|push CODE DIR [--delete] | list | create NAME [DIR]   (list/create need ROOMLEAF_ADMIN)')
  goOffline(db)
}
main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1) })
