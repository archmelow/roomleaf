// roomleaf CLI: lets Claude (or anyone with the code) work on a room as files.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initializeApp } from 'firebase/app'
import { getDatabase, connectDatabaseEmulator, ref, set, get, onValue, goOffline } from 'firebase/database'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import { unzipSync } from 'fflate'
import { RoomStore, newId, sha1 } from './room-store.js'
import { createRoom, tidy, unzip } from './import.js'
import { attend, serve } from './agent.js'
import text from './ot-text.js'
import { normaliseCode, prettyCode } from './connect.js'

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

// The parts two token lists do not share, as ['=' | '+' | '-', text].
function compare(a, b) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length, endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const n = endA - start, m = endB - start
  const chunks = [['=', a.slice(0, start).join('')]]
  if (n * m <= 25e6) {
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
    let i = 0, j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) { chunks.push(['=', a[start + i]]); i++; j++ }
      else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) chunks.push(['-', a[start + i++]])
      else chunks.push(['+', b[start + j++]])
    }
  } else chunks.push(['-', a.slice(start, endA).join('')], ['+', b.slice(start, endB).join('')])
  chunks.push(['=', a.slice(endA).join('')])
  return chunks
}

// Edit script from one text to another: by line, then by word inside changed
// lines, so what others are typing nearby survives.
export function diffToOps(before, after) {
  const lines = s => s.match(/[^\n]*\n|[^\n]+$/g) || []
  const words = s => s.match(/[\p{L}\p{N}]+|[^]/gu) || []
  const op = []
  let p = 0, removed = '', added = ''
  const flush = () => {
    for (const [kind, s] of compare(words(removed), words(added))) {
      if (!s) continue
      const last = op.at(-1)
      if (kind === '=') p += s.length
      else if (kind === '+') {
        if (last?.i !== undefined && last.p + last.i.length === p) last.i += s
        else op.push({ p, i: s })
        p += s.length
      } else if (last?.d !== undefined && last.p === p) last.d += s
      else op.push({ p, d: s })
    }
    removed = added = ''
  }
  for (const [kind, s] of compare(lines(before), lines(after))) {
    if (kind === '-') removed += s
    else if (kind === '+') added += s
    else if (s) { flush(); p += s.length }
  }
  flush()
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

// Being in the room: DIR mirrors it both ways, as it happens, until stopped.
// Edits by others appear in the files; saving a file sends the change at once.
// Prints one line per chat message and arrival, so an agent can react to them.
async function live(store, db, dir, { say = line => console.log(line), onChat } = {}) {
  const me = `P_claude_${newId().slice(0, 8)}`
  const base = new Map() // document id -> {path, v, text} as last written to disk
  const listening = new Set()
  const tree = await store.getTree()
  if (!(await store.getMeta())) throw new Error('no such room')
  let queue = Promise.resolve()
  const enqueue = job => { queue = queue.then(job).catch(error => say(`[error] ${error.message}`)) }
  const inside = p => {
    const target = path.resolve(dir, p)
    if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error(`unsafe path ${p}`)
    return target
  }
  const read = p => { try { return fs.readFileSync(inside(p), 'utf8').replace(/\r\n?/g, '\n') } catch { return null } }
  const write = (p, contents) => {
    fs.mkdirSync(path.dirname(inside(p)), { recursive: true })
    const temporary = path.join(path.dirname(inside(p)), `.roomleaf-${process.pid}`)
    fs.writeFileSync(temporary, contents)
    fs.renameSync(temporary, inside(p)) // never a half-written file
  }
  let where = {}
  const presence = () => store.setPresence(me, { uid: 'claude', name: 'Claude', doc: null, row: null, column: null, ...where })
  const showAt = (id, text, p) => {
    const before = text.slice(0, p).split('\n')
    where = { doc: id, row: before.length - 1, column: before.at(-1).length }
    presence().catch(() => {})
  }

  // Sends what was saved locally, then brings the file up to date.
  async function sync(id) {
    const known = base.get(id)
    if (!known) return
    const session = store.doc(id)
    await session.ready
    const now = read(known.path)
    if (now === null) return // deleted here: only `rm` deletes for everybody
    if (now === '' && known.text.length > 1 && Date.now() - fs.statSync(inside(known.path)).mtimeMs < 3000) return
    if (now !== known.text) {
      const op = diffToOps(known.text, now)
      await session.commit({ op, v: known.v, src: me, uid: 'claude' })
      store.touch('Claude')
      showAt(id, session.text, op.at(-1).p)
    }
    // From here to the write nothing waits, so the file cannot change unseen.
    const { version: v, text: shared } = session
    const latest = read(known.path)
    let out = shared
    if (latest !== null && latest !== now) { // saved again meanwhile: keep that on top
      out = text.apply(shared, text.transform(diffToOps(now, latest), diffToOps(now, shared), 'left'))
    }
    base.set(id, { path: known.path, v, text: shared })
    if (out !== latest) write(known.path, out)
  }

  async function syncTree() {
    const paths = pathsOf(tree)
    const ids = new Set(paths.values())
    for (const [id, known] of base) {
      if (ids.has(id)) continue
      if (read(known.path) === known.text) fs.rmSync(inside(known.path))
      base.delete(id)
    }
    for (const [p, id] of paths) {
      const entity = tree[id]
      if (entity.type === 'folder') { fs.mkdirSync(inside(p), { recursive: true }); continue }
      const known = base.get(id)
      if (known && known.path !== p) {
        await sync(id)
        fs.mkdirSync(path.dirname(inside(p)), { recursive: true })
        fs.renameSync(inside(known.path), inside(p))
        base.set(id, { ...base.get(id), path: p })
      }
      if (known) continue
      if (entity.type === 'file') {
        write(p, await store.getBlob(entity.hash))
        base.set(id, { path: p, hash: entity.hash })
        continue
      }
      const session = store.doc(id)
      await session.ready
      write(p, session.text)
      base.set(id, { path: p, v: session.version, text: session.text })
      if (!listening.has(id)) {
        listening.add(id)
        session.listeners.add((v, record) => { if (record.src !== me) enqueue(() => sync(id)) })
      }
    }
  }

  fs.mkdirSync(dir, { recursive: true })
  if (localFiles(dir).length) throw new Error(`${dir} is not empty`)
  await syncTree()
  const stamps = new Map()
  const stamp = p => { const s = fs.statSync(inside(p)); return `${s.mtimeMs}:${s.size}` }
  for (const p of localFiles(dir)) stamps.set(p, stamp(p))

  async function sendNew(p) {
    const parts = p.split('/')
    let parent = ROOT
    for (const name of parts.slice(0, -1)) {
      const found = Object.entries(tree).find(([, e]) => e.parent === parent && e.name === name && e.type === 'folder')
      const id = found ? found[0] : await store.addFolder(name, parent)
      tree[id] ||= { type: 'folder', name, parent, created: Date.now() }
      parent = id
    }
    const name = parts.at(-1), old = pathsOf(tree).get(p)
    if (isText(name)) {
      const contents = read(p), id = await store.addDoc(name, parent, contents)
      tree[id] = { type: 'doc', name, parent, created: Date.now() }
      const session = store.doc(id)
      listening.add(id)
      session.listeners.add((v, record) => { if (record.src !== me) enqueue(() => sync(id)) })
      base.set(id, { path: p, v: 0, text: contents })
    } else {
      const bytes = new Uint8Array(fs.readFileSync(inside(p)))
      if (old && tree[old].hash === await sha1(bytes)) return
      if (old) { base.delete(old); delete tree[old]; await store.removeEntities([old]) }
      const { id, hash } = await store.addFile(name, parent, bytes)
      tree[id] = { type: 'file', name, parent, hash, size: bytes.length }
      base.set(id, { path: p, hash })
    }
  }

  const scan = async () => {
    const byPath = new Map([...base].map(([id, known]) => [known.path, id]))
    for (const p of localFiles(dir)) {
      const now = stamp(p)
      if (stamps.get(p) === now) continue
      if (Date.now() - Number(now.split(':')[0]) < 150) continue // may still be being written
      const id = byPath.get(p)
      if (id && base.get(id).text !== undefined) await sync(id)
      else await sendNew(p)
      stamps.set(p, now)
    }
  }
  setInterval(() => enqueue(scan), 250)

  store.watchTree(tree, (id, now) => {
    if (now) tree[id] = now
    else delete tree[id]
    enqueue(syncTree)
  })
  onValue(ref(db, '.info/connected'), s => { if (s.val()) presence().catch(error => say(`[error] ${error.message}`)) })
  const people = new Map()
  store.watchPresence(
    (id, p) => { if (id !== me && !people.has(id)) { people.set(id, p.name); say(`[joined] ${p.name}`) } },
    id => { if (people.has(id)) { say(`[left] ${people.get(id)}`); people.delete(id) } })
  store.watchChat(m => { if (m.uid !== 'claude') (onChat || (() => say(`[chat] ${m.name}: ${m.text}`)))(m) })
  say(`[live] in the room; files are in ${dir}`)
  return {
    // resolves when everything saved so far is in the room
    flush: async () => { await new Promise(r => setTimeout(r, 200)); enqueue(scan); await queue },
    closed: new Promise(resolve => { process.once('SIGTERM', resolve); process.once('SIGINT', resolve) }).then(async () => {
      await queue
      await store.clearPresence(me)
    }),
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const config = JSON.parse(fs.readFileSync(process.env.ROOMLEAF_CONFIG || path.join(import.meta.dirname, 'config.json')))
  const agent = command === 'create' || command === 'serve'
  const app = initializeApp(config.firebase)
  const db = getDatabase(app)
  if (config.emulator) connectDatabaseEmulator(db, config.emulator.host, config.emulator.port, process.env.ROOMLEAF_ADMIN ? { mockUserToken: 'owner' } : agent ? { mockUserToken: { sub: config.emulator.agentUid } } : {})
  else if (process.env.ROOMLEAF_ADMIN) await signInWithEmailAndPassword(getAuth(app), config.adminEmail, process.env.ROOMLEAF_ADMIN)
  else if (agent) { // with the agent's account, which may list and add rooms
    const { email, password } = JSON.parse(fs.readFileSync(process.env.ROOMLEAF_AGENT || path.join(os.homedir(), '.config/roomleaf/agent.json')))
    await signInWithEmailAndPassword(getAuth(app), email, password)
  }
  const store = code => new RoomStore(db, normaliseCode(code))
  if (command === 'pull') await pull(store(args[0]), args[1])
  else if (command === 'push') await push(store(args[0]), args[1], { deleteMissing: args.includes('--delete') })
  else if (command === 'live') await (await live(store(args[0]), db, args[1])).closed
  else if (command === 'attend') await attend({ store: store(args[0]), dir: args[1], live: (dir, options) => live(store(args[0]), db, dir, options) })
  else if (command === 'serve') await serve({ db, dir: args[0] })
  else if (command === 'say') await store(args[0]).addChat({ uid: 'claude', name: 'Claude', text: args.slice(1).join(' '), src: 'claude' })
  else if (command === 'chat') for (const m of (await store(args[0]).getChat()).slice(-30)) console.log(`${m.name}: ${m.text}`)
  else if (command === 'rm') {
    const id = pathsOf(await store(args[0]).getTree()).get(args[1])
    if (!id) throw new Error(`${args[1]} is not in the room`)
    await store(args[0]).removeEntities([id])
  } else if (command === 'pdf') { // the PDF and log somebody's browser made last
    const last = await store(args[0]).getLast()
    if (!last) throw new Error('nobody has compiled this paper yet')
    fs.mkdirSync(args[1], { recursive: true })
    for (const [name, bytes] of Object.entries(unzipSync(await store(args[0]).getLastBytes(last)))) {
      if (/^output\.(pdf|log|blg)$/.test(name)) fs.writeFileSync(path.join(args[1], name), bytes)
    }
  } else if (command === 'list') {
    for (const code of Object.keys((await get(ref(db, 'index'))).val() || {})) {
      console.log(prettyCode(code), (await store(code).getMeta())?.name)
    }
  } else if (command === 'create') { // create ZIP-OR-DIR [NAME]
    let [source, name] = args
    if (args[2]) [name, source] = args // create NAME DIR CODE, as the tests do
    const files = fs.statSync(source).isDirectory()
      ? tidy(Object.fromEntries(fs.readdirSync(source, { recursive: true }).map(p => p.split(path.sep).join('/'))
        .filter(p => fs.statSync(path.join(source, p)).isFile()).map(p => [p, new Uint8Array(fs.readFileSync(path.join(source, p)))])))
      : unzip(new Uint8Array(fs.readFileSync(source)))
    const room = await createRoom(db, {
      files, name, fallback: path.basename(path.resolve(source)).replace(/\.zip$/i, ''),
      ...(args[2] ? { code: normaliseCode(args[2]) } : {}),
    })
    console.log(`"${room.name}": ${room.total} files, main file ${room.root}`)
    console.log('room code:', prettyCode(room.code))
  } else console.log('usage: roomleaf serve DIR | live CODE DIR | say CODE TEXT | chat CODE | pdf CODE DIR | rm CODE PATH | pull|push CODE DIR [--delete] | list | create ZIP|DIR [NAME]   (list needs ROOMLEAF_ADMIN)')
  goOffline(db)
}
main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1) })
