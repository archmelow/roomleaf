// Everything that touches the shared database. One room = one paper.
//
// rooms/$code/
//   meta      {name, rootDoc, compiler, created}
//   tree/$id  {type: 'doc'|'file'|'folder', name, parent, hash?, size?, created}
//   docs/$id/snap     {v, text}
//   docs/$id/ops/$v   {op: JSON, src, uid, t}   op number v turns version v into v+1
//   blobs/$hash       {n, p: {0: base64, ...}}
//   last      {build, root, compiler, source, n, files}   the latest PDF, shown on opening
//   pdfs/$build/$i    base64 pieces of its zip
//   chat/$push        {uid, name, text, t}
//   agent             {autopilot, status}
//   presence/$client  {uid, name, doc, row, column}
//
// The room code is the path, and the rules forbid listing `rooms`, so knowing
// the code is what grants access.
import {
  ref, get, set, update, push, remove, runTransaction, onChildAdded,
  onChildChanged, onChildRemoved, onValue, onDisconnect, query, orderByKey,
  startAt, serverTimestamp,
} from 'firebase/database'
import text from './ot-text.js'

const SNAPSHOT_EVERY = 50
const PART = 4 * 1024 * 1024 // characters of base64 per database value
const SMALL_PART = 256 * 1024 // small enough not to hold up someone's typing

// Keeps immutable downloads in this browser, to save time and database quota.
async function throughCache(key, load) {
  const cache = await globalThis.caches?.open('roomleaf-data').catch(() => null)
  if (!cache) return load()
  const url = `${location.origin}/roomleaf-data/${key}`
  const hit = await cache.match(url)
  if (hit) return new Uint8Array(await hit.arrayBuffer())
  const bytes = await load()
  if (bytes) await cache.put(url, new Response(bytes)).catch(() => {})
  return bytes
}

// Numeric keys sort numerically in the Realtime Database.
const versionKey = v => String(v)

export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export async function sha1(bytes) {
  const digest = await crypto.subtle.digest('SHA-1', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function toBase64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  }
  return btoa(s)
}

function fromBase64(s) {
  return Uint8Array.from(atob(s), c => c.charCodeAt(0))
}

export class RoomStore {
  constructor(db, code) {
    this.db = db
    this.code = code
    this.docs = new Map() // docId -> DocSession
    this.blobCache = new Map()
  }

  ref(path = '') {
    return ref(this.db, `rooms/${this.code}${path ? '/' + path : ''}`)
  }

  async getMeta() {
    return (await get(this.ref('meta'))).val()
  }

  updateMeta(fields) {
    return update(this.ref('meta'), fields)
  }

  // Remembers for the project list when, and by whom, the paper was changed.
  touch(name) {
    if (Date.now() - (this.touched || 0) < 60000) return
    this.touched = Date.now()
    this.updateMeta({ updated: this.touched, updatedBy: name }).catch(() => {})
  }

  async getTree() {
    return (await get(this.ref('tree'))).val() || {}
  }

  // --- files and folders ---------------------------------------------------

  async addFolder(name, parent) {
    const id = newId()
    await set(this.ref(`tree/${id}`), { type: 'folder', name, parent, created: Date.now() })
    return id
  }

  async addDoc(name, parent, content = '') {
    const id = newId()
    await update(this.ref(), {
      [`docs/${id}/snap`]: { v: 0, text: content },
      [`tree/${id}`]: { type: 'doc', name, parent, created: Date.now() },
    })
    return id
  }

  async addFile(name, parent, bytes) {
    const id = newId()
    const hash = await this.putBlob(bytes)
    await set(this.ref(`tree/${id}`), {
      type: 'file', name, parent, hash, size: bytes.length, created: Date.now(),
    })
    return { id, hash }
  }

  updateEntity(id, fields) {
    return update(this.ref(`tree/${id}`), fields)
  }

  removeEntities(ids) {
    // Only the tree entry goes; the document's edits stay in the database, so
    // a deletion can be undone from the admin side.
    return update(this.ref('tree'), Object.fromEntries(ids.map(id => [id, null])))
  }

  async putBlob(bytes) {
    const hash = await sha1(bytes)
    const existing = await get(this.ref(`blobs/${hash}/n`))
    if (!existing.exists()) {
      const b64 = toBase64(bytes)
      const n = Math.max(1, Math.ceil(b64.length / PART))
      for (let i = 0; i < n; i++) {
        await set(this.ref(`blobs/${hash}/p/${i}`), b64.slice(i * PART, (i + 1) * PART))
      }
      await set(this.ref(`blobs/${hash}/n`), n) // written last: marks it complete
    }
    this.blobCache.set(hash, bytes)
    return hash
  }

  async getBlob(hash) {
    if (this.blobCache.has(hash)) return this.blobCache.get(hash)
    const bytes = await throughCache(`blob/${hash}`, async () => {
      const n = (await get(this.ref(`blobs/${hash}/n`))).val()
      return n ? this.getParts(`blobs/${hash}/p`, n) : null
    })
    if (bytes) this.blobCache.set(hash, bytes)
    return bytes
  }

  async getParts(path, n) {
    const parts = await Promise.all(Array.from({ length: n }, (_, i) => get(this.ref(`${path}/${i}`))))
    if (parts.some(p => !p.exists())) throw new Error(`${path} is incomplete`)
    return fromBase64(parts.map(p => p.val()).join(''))
  }

  // --- the latest PDF ------------------------------------------------------

  async getLast() {
    return (await get(this.ref('last'))).val()
  }

  getLastBytes({ build, n }) {
    return throughCache(`pdf/${this.code}/${build}`, () => this.getParts(`pdfs/${build}`, n))
  }

  async putLast(info, bytes) {
    const b64 = toBase64(bytes)
    const n = Math.ceil(b64.length / SMALL_PART)
    for (let i = 0; i < n; i++) {
      await set(this.ref(`pdfs/${info.build}/${i}`), b64.slice(i * SMALL_PART, (i + 1) * SMALL_PART))
    }
    let previous = null
    await runTransaction(this.ref('last'), current => {
      previous = current
      return { ...info, n }
    }, { applyLocally: false })
    if (previous && previous.build !== info.build) await remove(this.ref(`pdfs/${previous.build}`))
  }

  // --- documents -----------------------------------------------------------

  doc(id) {
    if (!this.docs.has(id)) this.docs.set(id, new DocSession(this, id))
    return this.docs.get(id)
  }

  async getDocText(id) {
    const session = this.doc(id)
    await session.ready
    return session.text
  }

  // --- change feeds --------------------------------------------------------

  // Calls back with (id, entity|null, previous|null) for every later change.
  watchTree(initial, onChange) {
    const known = new Map(Object.entries(initial))
    const upsert = snap => {
      const before = known.get(snap.key) || null
      const now = snap.val()
      if (JSON.stringify(before) === JSON.stringify(now)) return
      known.set(snap.key, now)
      onChange(snap.key, now, before)
    }
    const r = this.ref('tree')
    const stops = [
      onChildAdded(r, upsert),
      onChildChanged(r, upsert),
      onChildRemoved(r, snap => {
        const before = known.get(snap.key) || null
        known.delete(snap.key)
        onChange(snap.key, null, before)
      }),
    ]
    return () => stops.forEach(stop => stop())
  }

  watchMeta(cb) {
    return onValue(this.ref('meta'), snap => cb(snap.val()))
  }

  // --- presence and chat ---------------------------------------------------

  async setPresence(clientId, value) {
    const r = this.ref(`presence/${clientId}`)
    await onDisconnect(r).remove()
    await set(r, value)
  }

  clearPresence(clientId) {
    return remove(this.ref(`presence/${clientId}`))
  }

  async getPresence() {
    return (await get(this.ref('presence'))).val() || {}
  }

  watchPresence(onUpdate, onGone) {
    const r = this.ref('presence')
    const stops = [
      onChildAdded(r, s => onUpdate(s.key, s.val())),
      onChildChanged(r, s => onUpdate(s.key, s.val())),
      onChildRemoved(r, s => onGone(s.key)),
    ]
    return () => stops.forEach(stop => stop())
  }

  // agent/{autopilot: {by, goal, t}, status: {state, text, t}}: how Claude and the page talk
  setAgent(values) {
    return update(this.ref('agent'), values)
  }

  watchAgent(key, cb) {
    return onValue(this.ref(`agent/${key}`), s => cb(s.val()))
  }

  async getChat() {
    const snap = await get(this.ref('chat'))
    const out = []
    snap.forEach(child => { out.push({ id: child.key, ...child.val() }) })
    return out
  }

  async addChat(message) {
    const r = push(this.ref('chat'))
    await set(r, { ...message, t: serverTimestamp() })
    return r.key
  }

  watchChat(cb) {
    const from = push(this.ref('chat')).key // keys are time ordered
    return onChildAdded(query(this.ref('chat'), orderByKey(), startAt(from)), s =>
      cb({ id: s.key, ...s.val() })
    )
  }
}

// One open document. Holds the authoritative text by replaying numbered edits,
// and commits local edits by claiming the next free number.
export class DocSession {
  constructor(store, id) {
    this.store = store
    this.id = id
    this.ops = new Map() // version -> {op, src, uid, t}
    this.listeners = new Set()
    this.versionWaiters = []
    this.commitQueue = Promise.resolve()
    this.ready = this.load()
  }

  async load() {
    const snap = (await get(this.store.ref(`docs/${this.id}/snap`))).val()
    if (!snap) throw new Error(`document ${this.id} not found`)
    this.base = snap.v
    this.version = snap.v
    this.text = snap.text || ''
    const later = query(
      this.store.ref(`docs/${this.id}/ops`), orderByKey(), startAt(versionKey(this.base))
    )
    const existing = await get(later)
    existing.forEach(child => { this.receive(Number(child.key), child.val()) })
    this.stop = onChildAdded(later, child => this.receive(Number(child.key), child.val()))
  }

  receive(v, record) {
    if (v < this.version || this.ops.has(v)) return
    this.ops.set(v, { ...record, op: JSON.parse(record.op) })
    // Apply strictly in order, whatever order events arrive in.
    while (this.ops.has(this.version)) {
      const current = this.ops.get(this.version)
      this.text = text.apply(this.text, current.op)
      const at = this.version++
      for (const listener of this.listeners) listener(at, current)
    }
    this.versionWaiters = this.versionWaiters.filter(([wanted, resolve]) => {
      if (this.version < wanted) return true
      resolve()
      return false
    })
  }

  waitForVersion(v) {
    if (this.version >= v) return Promise.resolve()
    return new Promise(resolve => this.versionWaiters.push([v, resolve]))
  }

  // Edits from version `from` on, or null if they are older than our snapshot.
  async opsSince(from) {
    if (from < this.base) {
      const snap = await get(query(
        this.store.ref(`docs/${this.id}/ops`), orderByKey(), startAt(versionKey(from))
      ))
      snap.forEach(child => {
        const v = Number(child.key)
        if (v < this.base && !this.ops.has(v)) {
          this.ops.set(v, { ...child.val(), op: JSON.parse(child.val().op) })
        }
      })
      this.base = from
    }
    const out = []
    for (let v = from; v < this.version; v++) {
      if (!this.ops.has(v)) return null
      out.push([v, this.ops.get(v)])
    }
    return out
  }

  // Serialised, so two local edits never race each other.
  commit(args) {
    const result = this.commitQueue.then(() => this._commit(args))
    this.commitQueue = result.catch(() => {})
    return result
  }

  async _commit({ op, v, src, uid, dupIfSource = [] }) {
    await this.ready
    if (v > this.version) throw new Error('edit is from a future version')
    let at = v
    for (;;) {
      const newer = await this.opsSince(at)
      if (!newer) throw new Error('edit is based on a version that is too old')
      for (const [version, other] of newer) {
        // A resend of an edit that did get through before a disconnection.
        if (dupIfSource.includes(other.src) && version >= v) return { duplicate: true, v: version }
        op = text.transform(op, other.op, 'left')
        at = version + 1
      }
      text.apply(this.text, op) // throws on an invalid edit before it is shared
      const record = { op: JSON.stringify(op), src, uid, t: serverTimestamp() }
      const { committed } = await runTransaction(
        this.store.ref(`docs/${this.id}/ops/${versionKey(at)}`),
        current => (current === null ? record : undefined),
        { applyLocally: false }
      )
      await this.waitForVersion(at + 1)
      if (committed) {
        if ((at + 1) % SNAPSHOT_EVERY === 0) this.snapshot().catch(() => {})
        return { v: at }
      }
      // Someone else took this number: transform over theirs and try the next.
    }
  }

  snapshot() {
    const snap = { v: this.version, text: this.text }
    return runTransaction(
      this.store.ref(`docs/${this.id}/snap`),
      current => (current && current.v >= snap.v ? undefined : snap),
      { applyLocally: false }
    )
  }
}
