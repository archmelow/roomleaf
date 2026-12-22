// Plays the part of Overleaf's server inside the browser: a stand-in for the
// socket.io connection and for the HTTP API, both backed by RoomStore.
import { zipSync, unzipSync } from 'fflate'
import { sha1 } from './room-store.js'
import { parseSyncTex, syncToPdf, syncToCode } from './synctex.js'

const ROOT = 'root'
const MAX_SAVED_PDF = 30 * 1024 * 1024
const TEXT_EXTENSIONS = new Set([
  'tex', 'latex', 'sty', 'cls', 'bst', 'bib', 'bibtex', 'txt', 'tikz', 'mtx',
  'rtex', 'md', 'asy', 'lbx', 'bbx', 'cbx', 'm', 'lco', 'dtx', 'ins', 'ist',
  'def', 'clo', 'ldf', 'rmd', 'lua', 'gv', 'mf', 'yml', 'yaml', 'lhs', 'mk',
  'xmpdata', 'cfg', 'rnw', 'ltx', 'inc',
])
const MIME = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  svg: 'image/svg+xml', gif: 'image/gif', log: 'text/plain; charset=utf-8',
}
const extension = name => name.split('.').pop().toLowerCase()
const encodeLine = line => unescape(encodeURIComponent(line)) // wire format of joinDoc

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const noContent = () => new Response(null, { status: 204 })

export class Backend {
  constructor({ store, engine, me, code, meta, tree }) {
    Object.assign(this, { store, engine, me, code, meta, tree })
    this.projectId = code
    this.publicId = `P_${me.id}_${Math.random().toString(36).slice(2, 10)}`
    this.socket = new FakeSocket(this)
    this.joined = new Map() // docId -> stop listening
    this.outputs = new Map() // build id -> Map(path -> bytes)
    this.history = null
    this.textBlobs = new Map()
    this.stops = []
  }

  start() {
    const { store, socket } = this
    this.stops.push(
      store.watchTree(this.tree, (id, now, before) => this.onTreeChange(id, now, before)),
      store.watchPresence(
        (clientId, p) => clientId !== this.publicId &&
          socket.receive('clientTracking.clientUpdated', this.presenceView(clientId, p)),
        clientId => clientId !== this.publicId &&
          socket.receive('clientTracking.clientDisconnected', clientId)
      ),
      store.watchChat(m => {
        if (m.src !== this.publicId) socket.receive('new-chat-message', this.chatView(m))
      })
    )
    this.updatePresence({})
  }

  presenceView(clientId, p) {
    return {
      id: clientId, user_id: p.uid, email: '', name: p.name,
      doc_id: p.doc || null, row: p.row ?? null, column: p.column ?? null,
    }
  }

  updatePresence({ doc_id: doc, row, column }) {
    return this.store.setPresence(this.publicId, {
      uid: this.me.id, name: this.me.name, doc: doc ?? null, row: row ?? null, column: column ?? null,
    }).catch(error => console.error('[roomleaf] presence', error))
  }

  // --- tree ----------------------------------------------------------------

  entityView(id, e) {
    if (e.type === 'folder') return { _id: id, name: e.name, folders: [], fileRefs: [], docs: [] }
    if (e.type === 'doc') return { _id: id, name: e.name }
    return { _id: id, name: e.name, hash: e.hash, size: e.size, linkedFileData: null, created: new Date(e.created).toISOString() }
  }

  folderView(id = ROOT) {
    const view = id === ROOT
      ? { _id: ROOT, name: 'rootFolder', folders: [], fileRefs: [], docs: [] }
      : this.entityView(id, this.tree[id])
    for (const [childId, e] of Object.entries(this.tree)) {
      if (e.parent !== id) continue
      if (e.type === 'folder') view.folders.push(this.folderView(childId))
      else (e.type === 'doc' ? view.docs : view.fileRefs).push(this.entityView(childId, e))
    }
    return view
  }

  pathOf(id) {
    const parts = []
    for (let at = id; at !== ROOT; at = this.tree[at].parent) {
      if (!this.tree[at]) return null // an ancestor was deleted
      parts.unshift(this.tree[at].name)
    }
    return parts.join('/')
  }

  files() {
    return Object.entries(this.tree)
      .map(([id, e]) => ({ id, ...e, path: this.pathOf(id) }))
      .filter(e => e.path !== null)
  }

  child(parent, name) {
    return Object.entries(this.tree).find(([, e]) => e.parent === parent && e.name === name)
  }

  onTreeChange(id, now, before) {
    const { socket } = this
    if (!now) {
      delete this.tree[id]
      socket.receive('removeEntity', id, 'user')
      return
    }
    this.tree[id] = now
    if (!before) {
      const event = { folder: 'reciveNewFolder', doc: 'reciveNewDoc', file: 'reciveNewFile' }[now.type]
      socket.receive(event, now.parent, this.entityView(id, now), 'editor', null, null)
      return
    }
    if (before.name !== now.name) socket.receive('reciveEntityRename', id, now.name)
    if (before.parent !== now.parent) socket.receive('reciveEntityMove', id, now.parent)
  }

  projectView() {
    const owner = { _id: 'owner', first_name: 'Room', last_name: 'owner', email: '', privileges: 'owner' }
    return {
      _id: this.projectId, name: this.meta.name, rootDoc_id: this.meta.rootDoc,
      rootFolder: [this.folderView()], publicAccesLevel: 'private',
      compiler: this.meta.compiler || 'pdflatex', imageName: 'texlive-full:2026.1',
      spellCheckLanguage: this.meta.spellCheckLanguage ?? 'en', deletedByExternalDataSource: false,
      owner, members: [], invites: [], tokens: {},
      features: {
        collaborators: -1, versioning: false, compileTimeout: 240, compileGroup: 'standard',
        references: true, referencesSearch: true, trackChanges: false, trackChangesVisible: false,
        symbolPalette: false,
      },
    }
  }

  // --- socket messages -----------------------------------------------------

  async onMessage(event, args) {
    switch (event) {
      case 'joinDoc': return this.joinDoc(...args)
      case 'leaveDoc': return []
      case 'applyOtUpdate': return this.applyOtUpdate(...args)
      case 'clientTracking.updatePosition':
        this.updatePresence(args[0])
        return []
      case 'clientTracking.getConnectedUsers': {
        const all = await this.store.getPresence()
        return [Object.entries(all).map(([client_id, p]) => ({
          client_id, user_id: p.uid, email: '', first_name: p.name, last_name: '',
          cursorData: p.doc ? { doc_id: p.doc, row: p.row, column: p.column } : undefined,
        }))]
      }
      default: return []
    }
  }

  async joinDoc(docId, ...rest) {
    const from = typeof rest[0] === 'number' ? rest[0] : -1
    const session = this.store.doc(docId)
    await session.ready
    let ops = []
    if (from >= 0) {
      const missed = await session.opsSince(from)
      if (!missed) throw new Error('doc ops range is not loaded in redis')
      ops = missed.map(([v, r]) => this.updateView(docId, v, r))
    }
    if (!this.joined.has(docId)) {
      const listener = (v, record) => {
        const mine = record.src === this.publicId
        this.socket.receive('otUpdateApplied', mine ? { v, doc: docId } : this.updateView(docId, v, record))
      }
      session.listeners.add(listener)
      this.joined.set(docId, () => session.listeners.delete(listener))
    }
    return [
      session.text.split('\n').map(encodeLine), session.version, ops, {}, 'sharejs-text-ot',
      { canSkipLeaveDoc: true },
    ]
  }

  updateView(docId, v, r) {
    return { doc: docId, v, op: r.op, meta: { source: r.src, user_id: r.uid, ts: r.t } }
  }

  async applyOtUpdate(docId, update) {
    const result = await this.store.doc(docId).commit({
      op: update.op, v: update.v, src: this.publicId, uid: this.me.id, dupIfSource: update.dupIfSource,
    })
    if (result.duplicate) this.socket.receive('otUpdateApplied', { v: update.v, doc: docId })
    return []
  }

  chatView(m) {
    return {
      id: m.id, content: m.text, timestamp: m.t, room_id: this.projectId,
      user: { id: m.uid, first_name: m.name, last_name: '', email: '' }, clientId: m.src,
    }
  }

  // --- HTTP API ------------------------------------------------------------

  // Returns a Response, or null when the path is not part of the API.
  async handle(method, url, body, formData) {
    const path = url.pathname
    if (path === '/system/messages') return json([])
    if (path === '/user/projects') return json({ projects: [] })
    if (path === '/user/contacts') return json({ contacts: [] })
    if (path === '/user/features') return json(this.projectView().features)
    if (path === '/user/settings') {
      if (method === 'POST') localStorage.setItem('roomleaf:settings', JSON.stringify({ ...loadSettings(), ...body }))
      return noContent()
    }
    if (/^\/(error|event|spelling|tutorial|user|editingSession)(\/|$)/.test(path)) return noContent()

    const match = path.match(/^\/(?:download\/)?project\/([^/]+)\/(.*)$/)
    if (!match) return null
    const rest = match[2].split('/').map(decodeURIComponent)
    const route = `${method} ${rest[0]}`

    switch (route) {
      case 'POST doc': case 'POST file': case 'POST folder':
        return rest.length === 1 ? this.create(rest[0], body) : this.changeEntity(rest, body)
      case 'DELETE doc': case 'DELETE file': case 'DELETE folder':
        return this.deleteEntity(rest[1])
      case 'GET doc': return this.download(rest[1])
      case 'POST upload': return this.upload(url, formData)
      case 'GET blob': return this.blob(rest[1])
      case 'POST settings': return this.saveSettings(body)
      case 'GET entities':
        return json({
          project_id: this.projectId,
          entities: this.files().filter(f => f.type !== 'folder').map(f => ({ path: '/' + f.path, type: f.type })),
        })
      case 'GET metadata': return this.metadata()
      case 'POST compile': return rest[1] === 'stop' ? this.stopCompile() : this.compile(body)
      case 'DELETE output': this.engine.reset(); return noContent()
      case 'GET build': return this.outputFile(rest)
      case 'GET output': return this.lastCompile()
      case 'GET sync': return this.sync(rest[1], url.searchParams)
      case 'POST flush': return noContent()
      case 'GET latest': return this.latestHistory()
      case 'GET changes': return rest[1] === 'users' ? json([]) : this.changesSince(Number(url.searchParams.get('since')))
      case 'POST references': return json({ keys: [] })
      case 'GET messages':
        return json((await this.store.getChat()).map(m => this.chatView(m)).reverse())
      case 'POST messages':
        return this.sendChat(body)
      case 'GET threads': return json({})
      case 'GET ranges': return json([])
      case 'GET members': return json({ members: [] })
      case 'GET invites': return json({ invites: [] })
      case 'GET tokens': return json({})
      case 'GET download': return this.zip()
      default: return json({ message: 'Not available in Roomleaf' }, 404)
    }
  }

  async metadataOf(id) {
    const source = await this.store.getDocText(id)
    const labels = [...source.matchAll(/\\label\{([^}]{1,80})\}/g)].map(m => m[1])
    const packageNames = [...source.matchAll(/^[^%\n]*\\usepackage(?:\[[^\]]*\])?\{([^}]{1,200})\}/gm)]
      .flatMap(m => m[1].split(',').map(s => s.trim()))
    return { labels, packages: {}, packageNames }
  }

  async metadata() {
    const docs = this.files().filter(f => f.type === 'doc' && /\.(tex|sty|cls)$/i.test(f.name))
    const entries = await Promise.all(docs.map(async d => [d.id, await this.metadataOf(d.id)]))
    return json({ projectId: this.projectId, projectMeta: Object.fromEntries(entries) })
  }

  async create(type, body) {
    const parent = body.parent_folder_id || ROOT
    if (!validName(body.name)) return json('invalid_file_name', 400)
    if (this.child(parent, body.name)) return json('file already exists', 400)
    if (type === 'folder') {
      const id = await this.store.addFolder(body.name, parent)
      return json(this.entityView(id, { type, name: body.name }))
    }
    if (type !== 'doc') return json({}, 404)
    const id = await this.store.addDoc(body.name, parent, '')
    return json({ _id: id, name: body.name })
  }

  async changeEntity([, id, action], body) {
    const entity = this.tree[id]
    if (action === 'metadata') {
      const meta = await this.metadataOf(id)
      const message = { docId: id, meta }
      if (body?.broadcast) this.socket.receive('broadcastDocMeta', message)
      return json(message)
    }
    if (!entity) return json({}, 404)
    if (action === 'rename') {
      if (!validName(body.name)) return json('invalid_file_name', 400)
      if (this.child(entity.parent, body.name)) return json('file already exists', 400)
      await this.store.updateEntity(id, { name: body.name })
      return noContent()
    }
    if (action === 'move') {
      for (let at = body.folder_id; at !== ROOT; at = this.tree[at]?.parent ?? ROOT) {
        if (at === id) return json('destination folder is a child folder of me', 400)
      }
      if (this.child(body.folder_id, entity.name)) return json('file already exists', 400)
      await this.store.updateEntity(id, { parent: body.folder_id })
      return noContent()
    }
    return json({}, 404)
  }

  async deleteEntity(id) {
    const ids = [id]
    for (let i = 0; i < ids.length; i++) {
      for (const [childId, e] of Object.entries(this.tree)) if (e.parent === ids[i]) ids.push(childId)
    }
    await this.store.removeEntities(ids)
    return noContent()
  }

  async folderFor(parent, relativePath) {
    let at = parent
    for (const name of relativePath.split('/').slice(0, -1).filter(Boolean)) {
      const existing = this.child(at, name)
      if (existing) { at = existing[0]; continue }
      const id = await this.store.addFolder(name, at)
      this.tree[id] = this.tree[id] || { type: 'folder', name, parent: at, created: Date.now() }
      at = id
    }
    return at
  }

  async upload(url, formData) {
    const file = formData.get('qqfile')
    const name = String(formData.get('name') || file.name)
    const relativePath = String(formData.get('relativePath') || '')
    if (!validName(name)) return json({ success: false, error: 'invalid_filename' }, 422)
    // Uploads run in parallel; creating their folders must not.
    const make = (this.folderLock || Promise.resolve()).then(() =>
      this.folderFor(url.searchParams.get('folder_id') || ROOT, relativePath.includes('/') ? relativePath : ''))
    this.folderLock = make.catch(() => {})
    const parent = await make
    const bytes = new Uint8Array(await file.arrayBuffer())
    return json({ success: true, ...(await this.putFile(name, parent, bytes)) })
  }

  async putFile(name, parent, bytes) {
    const existing = this.child(parent, name)
    const content = TEXT_EXTENSIONS.has(extension(name)) || /^(latexmkrc|\.latexmkrc|makefile)$/i.test(name)
      ? decodeText(bytes) : null
    if (existing) await this.store.removeEntities([existing[0]])
    if (content !== null) {
      const id = await this.store.addDoc(name, parent, content)
      if (existing && this.meta.rootDoc === existing[0]) await this.saveSettings({ rootDocId: id })
      return { entity_id: id, entity_type: 'doc' }
    }
    const { id, hash } = await this.store.addFile(name, parent, bytes)
    return { entity_id: id, entity_type: 'file', hash }
  }

  async blob(hash) {
    if (this.textBlobs.has(hash)) return new Response(this.textBlobs.get(hash))
    const bytes = await this.store.getBlob(hash)
    if (!bytes) return json({}, 404)
    const file = Object.values(this.tree).find(e => e.hash === hash)
    return new Response(bytes, {
      headers: { 'content-type': MIME[extension(file?.name || '')] || 'application/octet-stream' },
    })
  }

  async download(id) {
    return new Response(await this.store.getDocText(id), {
      headers: { 'content-disposition': `attachment; filename="${encodeURIComponent(this.tree[id].name)}"` },
    })
  }

  async saveSettings(body) {
    const fields = {}
    if (body.rootDocId) fields.rootDoc = body.rootDocId
    for (const key of ['compiler', 'name', 'spellCheckLanguage']) if (body[key] !== undefined) fields[key] = body[key]
    Object.assign(this.meta, fields)
    await this.store.updateMeta(fields)
    return noContent()
  }

  async sendChat(body) {
    await this.store.addChat({ uid: this.me.id, name: this.me.name, text: body.content, src: this.publicId })
    this.socket.receive('new-chat-message', this.chatView({
      id: `${Date.now()}`, uid: this.me.id, name: this.me.name, text: body.content, t: Date.now(), src: body.client_id,
    }))
    return noContent()
  }

  // Plain path -> bytes/text listing of the whole room.
  async contents() {
    const files = this.files().filter(f => f.type !== 'folder')
    return Promise.all(files.map(async f => ({
      path: f.path,
      hash: f.hash,
      contents: f.type === 'doc' ? await this.store.getDocText(f.id) : await this.store.getBlob(f.hash),
    })))
  }

  async zip() {
    const encoder = new TextEncoder()
    const entries = (await this.contents()).map(f => [
      f.path, typeof f.contents === 'string' ? encoder.encode(f.contents) : f.contents,
    ])
    return new Response(zipSync(Object.fromEntries(entries), { level: 6 }), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${encodeURIComponent(this.meta.name)}.zip"`,
      },
    })
  }

  // --- a minimal history feed, used by search and citation completion --------

  async listing() {
    const files = {}
    for (const f of this.files()) {
      if (f.type === 'file') files[f.path] = { hash: f.hash, byteLength: f.size }
      if (f.type === 'doc') {
        const content = await this.store.getDocText(f.id)
        const hash = await sha1(new TextEncoder().encode('text:' + content))
        this.textBlobs.set(hash, content)
        files[f.path] = { hash, stringLength: content.length }
      }
    }
    return files
  }

  async latestHistory() {
    this.history = { version: 0, files: await this.listing() }
    return json({ chunk: { history: { snapshot: { files: this.history.files }, changes: [] }, startVersion: 0 } })
  }

  async changesSince() {
    const before = this.history.files
    const after = await this.listing()
    const operations = []
    for (const path of Object.keys(before)) {
      if (before[path].hash !== after[path]?.hash) operations.push({ pathname: path, newPathname: '' })
    }
    for (const path of Object.keys(after)) {
      if (before[path]?.hash !== after[path].hash) operations.push({ pathname: path, file: after[path] })
    }
    this.history = { version: this.history.version + 1, files: after }
    const changes = operations.length ? [{ operations, timestamp: new Date().toISOString(), authors: [] }] : []
    return json({ changes, hasMore: false })
  }

  // --- compiling -----------------------------------------------------------

  async compile(body) {
    const build = `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`
    const root = body.rootResourcePath || this.pathOf(body.rootDoc_id || this.meta.rootDoc)
    const response = { compileGroup: 'standard', clsiServerId: 'browser', pdfDownloadDomain: '', outputFiles: [], stats: {}, timings: {} }
    if (!root) return json({ ...response, status: 'validation-problems', validationProblems: { mainFile: {} } })
    const started = performance.now()
    this.compiles = (this.compiles || 0) + 1
    clearTimeout(this.saving)
    const contents = await this.contents()
    const compiler = this.meta.compiler || 'pdflatex'
    const result = await this.engine.compile({ files: contents, root, compiler })
    if (result.stopped) return json({ ...response, status: 'terminated' })
    const files = new Map([['output.log', new TextEncoder().encode(result.log || result.error || '')]])
    if (result.blg) files.set('output.blg', new TextEncoder().encode(result.blg))
    if (result.pdf) files.set('output.pdf', result.pdf)
    this.outputs.clear() // only the latest build is ever shown
    this.outputs.set(build, files)
    this.synctex = { gz: result.synctex, root, parsed: null }
    if (result.pdf) {
      const save = () => this.saveCompile({ build, root, compiler, contents, files, synctex: result.synctex })
        .catch(error => console.error('[roomleaf] saving the PDF', error))
      this.saving = setTimeout(save, 3000) // only the last of a quick series
    }
    return json({
      ...response,
      status: result.pdf ? 'success' : 'failure',
      timings: { compileE2E: Math.round(performance.now() - started) },
      outputFiles: [...files].map(([path, bytes]) => this.outputView(build, path, bytes.length)),
    })
  }

  outputView(build, path, size) {
    const url = `/project/${this.projectId}/build/${build}/output/${path}`
    return { path, type: extension(path), build, size, url, downloadURL: url }
  }

  // Identifies everything the PDF depends on.
  async fingerprint(contents, root, compiler) {
    const encoder = new TextEncoder()
    const parts = await Promise.all(contents.map(async f => [f.path, f.hash || await sha1(encoder.encode(f.contents))]))
    return sha1(encoder.encode(JSON.stringify([root, compiler, parts.sort((a, b) => (a[0] < b[0] ? -1 : 1))])))
  }

  // Keeps the PDF in the room, so whoever opens it next sees it at once.
  async saveCompile({ build, root, compiler, contents, files, synctex }) {
    const source = await this.fingerprint(contents, root, compiler)
    const last = await this.store.getLast()
    if (last?.source === source) return
    const entries = Object.fromEntries(files)
    if (synctex) entries['synctex.gz'] = synctex
    if (this.engine.aux) entries['aux.json'] = new TextEncoder().encode(JSON.stringify(this.engine.aux))
    const zip = zipSync(entries, { level: 1 })
    if (zip.length > MAX_SAVED_PDF) return
    await this.store.putLast({
      build, root, compiler, source, files: [...files].map(([path, bytes]) => ({ path, size: bytes.length })),
    }, zip)
  }

  // The editor asks for this first when it opens.
  async lastCompile() {
    const last = await this.last
    if (!last || last.compiler !== (this.meta.compiler || 'pdflatex')) {
      this.engine.warmUp().catch(() => {})
      return json({}, 404)
    }
    const loading = this.store.getLastBytes(last).then(bytes => unzipSync(bytes))
    this.outputs.set(last.build, new Map(last.files.map(f => [f.path, loading.then(files => files[f.path], () => null)])))
    this.refresh(last, loading)
    return json({
      fromCache: true, clsiCacheShard: 'cache', status: 'success', compileGroup: 'standard', pdfDownloadDomain: '',
      options: { rootResourcePath: last.root, draft: false, stopOnFirstError: true, png2pdf: false },
      stats: {}, timings: {}, outputFiles: last.files.map(f => this.outputView(last.build, f.path, f.size)),
    })
  }

  // Behind the saved PDF: start TeX, and compile again if the paper has changed since.
  async refresh(last, loading) {
    let current = false
    try {
      const files = await loading
      if (!this.synctex) this.synctex = { gz: files['synctex.gz'], root: last.root, parsed: null }
      if (files['aux.json']) this.engine.aux = JSON.parse(new TextDecoder().decode(files['aux.json']))
      current = await this.fingerprint(await this.contents(), last.root, last.compiler) === last.source
    } catch (error) {
      console.error('[roomleaf] saved PDF', error)
    }
    await this.engine.warmUp().catch(() => {})
    if (!current && !this.compiles) window.dispatchEvent(new Event('pdf:recompile'))
  }

  stopCompile() {
    this.engine.stop()
    return noContent()
  }

  async outputFile([, build, , name]) {
    const bytes = await this.outputs.get(build)?.get(name)
    if (!bytes) return json({}, 404)
    return new Response(bytes, {
      headers: {
        'content-type': MIME[extension(name)] || 'text/plain; charset=utf-8',
        'content-length': String(bytes.length),
        'content-disposition': `inline; filename="${encodeURIComponent(this.meta.name)}.${extension(name)}"`,
      },
    })
  }

  sync(direction, params) {
    if (!this.synctex?.gz) return json({}, 404)
    this.synctex.parsed ||= parseSyncTex(this.synctex.gz)
    if (direction === 'code') {
      return json({ pdf: syncToPdf(this.synctex.parsed, params.get('file'), Number(params.get('line'))) })
    }
    const code = syncToCode(this.synctex.parsed, Number(params.get('page')), Number(params.get('h')), Number(params.get('v')))
    return code ? json({ code: [code] }) : json({}, 404)
  }
}

function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 150 && !/[/\\*\u0000-\u001f]|^\.\.?$|^\s|\s$/.test(name)
}

function decodeText(bytes) {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return s.includes('\u0000') ? null : s.replace(/\r\n?/g, '\n')
  } catch {
    return new TextDecoder('windows-1252').decode(bytes).replace(/\r\n?/g, '\n')
  }
}

export function loadSettings() {
  try { return JSON.parse(localStorage.getItem('roomleaf:settings')) || {} } catch { return {} }
}

// Looks like a socket.io v0 client, which is what the editor expects.
class FakeSocket {
  constructor(backend) {
    this.backend = backend
    this.handlers = new Map()
    this.socket = {
      connected: false, connecting: false, sessionid: backend.publicId,
      transport: { name: 'websocket' }, transports: ['websocket'],
      connect: () => this.connect(), disconnect: () => this.disconnect(),
    }
  }

  on(event, handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, [])
    this.handlers.get(event).push(handler)
  }

  removeListener(event, handler) {
    this.handlers.set(event, (this.handlers.get(event) || []).filter(h => h !== handler))
  }

  // Deliver a message from the "server" to the editor.
  receive(event, ...args) {
    const copy = JSON.parse(JSON.stringify(args.map(a => (a === undefined ? null : a))))
    for (const handler of [...(this.handlers.get(event) || [])]) handler(...copy)
  }

  emit(event, ...args) {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : () => {}
    const copy = JSON.parse(JSON.stringify(args))
    this.backend.onMessage(event, copy).then(
      results => callback(null, ...results),
      error => {
        console.error(`[roomleaf] ${event}`, error)
        callback({ message: error.message })
      }
    )
  }

  connect() {
    if (this.socket.connected) return
    this.socket.connected = true
    setTimeout(() => {
      this.receive('connect')
      this.receive('joinProjectResponse', {
        publicId: this.backend.publicId, protocolVersion: 2, permissionsLevel: 'readAndWrite',
        project: this.backend.projectView(),
      })
    })
  }

  disconnect() {
    if (!this.socket.connected) return
    this.socket.connected = false
    this.receive('disconnect')
  }
}
