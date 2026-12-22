import { connect, normaliseCode, prettyCode, whoAmI } from './connect.js'
import { RoomStore } from './room-store.js'
import { Backend, loadSettings } from './backend.js'
import { Engine } from './engine.js'
import BUILD from 'roomleaf:build' // file names of the compiled Overleaf editor

const base = new URL('.', location.href)

function setMeta(name, value, type) {
  const el = document.createElement('meta')
  el.name = name
  if (type) el.dataset.type = type
  if (type === 'boolean') { if (value) el.setAttribute('content', '') }
  else el.content = type === 'json' || type === 'number' ? JSON.stringify(value) : value
  document.head.append(el)
}

function describePage(backend, me) {
  const text = {
    'ol-csrfToken': '', 'ol-baseAssetPath': base.href, 'ol-project_id': backend.projectId,
    'ol-projectName': backend.meta.name, 'ol-usersEmail': '', 'ol-user_id': me.id, 'ol-wsUrl': '',
    'ol-mathJaxPath': new URL(BUILD.mathjax, base).href,
    'ol-dictionariesRoot': new URL(BUILD.dictionaries, base).href,
    'ol-defaultLatexCompiler': 'pdflatex', 'ol-loadingText': 'Loading',
    'ol-translationIoNotLoaded': 'Could not connect', 'ol-translationLoadErrorMessage': 'Could not load translations',
    'ol-translationUnableToJoin': 'Could not join the room',
  }
  const settings = {
    mode: 'default', editorTheme: 'textmate', editorLightTheme: 'textmate', editorDarkTheme: 'overleaf_dark',
    fontSize: 12, autoComplete: true, autoPairDelimiters: true, pdfViewer: 'pdfjs', syntaxValidation: true,
    previewTabs: false, fontFamily: 'lucida', lineHeight: 'normal', overallTheme: 'light-', mathPreview: true,
    breadcrumbs: true, editorTabs: true, nonBlinkingCursor: false, darkModePdf: false, floatingMenu: true,
    ...loadSettings(),
  }
  const theme = (name, dark) => ({ name, dark })
  const data = {
    'ol-i18n': { currentLangCode: 'en' },
    'ol-ExposedSettings': {
      appName: 'Roomleaf', isOverleaf: false, siteUrl: base.href, maxEntitiesPerProject: 2000,
      maxUploadSize: 50 * 1024 * 1024, projectUploadTimeout: 120000,
      textExtensions: ['tex', 'latex', 'sty', 'cls', 'bst', 'bib', 'bibtex', 'txt', 'tikz', 'mtx', 'rtex', 'md', 'asy',
        'lbx', 'bbx', 'cbx', 'm', 'lco', 'dtx', 'ins', 'ist', 'def', 'clo', 'ldf', 'rmd', 'lua', 'gv', 'mf', 'yml',
        'yaml', 'lhs', 'mk', 'xmpdata', 'cfg', 'rnw', 'ltx', 'inc'],
      editableFilenames: ['latexmkrc', '.latexmkrc', 'makefile', 'gnumakefile'],
      validRootDocExtensions: ['tex', 'Rtex', 'ltx', 'Rnw'],
      fileIgnorePattern: '**/{{__MACOSX,.git,.venv}{,/**},*.{dvi,aux,log,toc,out,synctex,fls,blg,gz}}',
      hasLinkUrlFeature: false, hasLinkedProjectFileFeature: false, hasLinkedProjectOutputFileFeature: false,
      wikiEnabled: false, templatesEnabled: false, labsEnabled: false, enableSubscriptions: false,
    },
    'ol-splitTestVariants': {}, 'ol-splitTestInfo': {}, 'ol-ab': {}, 'ol-userSettings': settings,
    'ol-user': {
      id: me.id, email: '', first_name: me.name, last_name: '', features: backend.projectView().features,
      featureSwitches: {}, refProviders: {}, inactiveTutorials: [], isAdmin: false,
    },
    'ol-learnedWords': [], 'ol-capabilities': ['chat'], 'ol-imageNames': [],
    'ol-languages': [{ code: 'en', name: 'English' }, { code: 'en_US', name: 'English (American)' }, { code: 'en_GB', name: 'English (British)' }],
    'ol-editorThemes': [theme('cobalt', true), theme('dracula', true), theme('eclipse', false), theme('monokai', true),
      theme('overleaf', false), theme('overleaf_dark', true), theme('textmate', false)],
    'ol-legacyEditorThemes': [], 'ol-inactiveTutorials': [], 'ol-projectTags': [], 'ol-compileSettings': { compileTimeout: 240 },
    'ol-navbar': { title: 'Roomleaf', items: [] }, 'ol-footer': { leftItems: [], rightItems: [] },
    'ol-overallThemes': [
      { name: 'System', val: 'system', path: '' }, { name: 'Dark', val: '', path: '' }, { name: 'Light', val: 'light-', path: '' },
    ],
  }
  for (const [k, v] of Object.entries(text)) setMeta(k, v)
  for (const [k, v] of Object.entries(data)) setMeta(k, v, 'json')
  setMeta('ol-maxDocLength', 2 * 1024 * 1024, 'number')
  setMeta('ol-maxReconnectGracefullyIntervalMs', 45000, 'number')
  setMeta('ol-otMigrationStage', 0, 'number')
  setMeta('ol-useShareJsHash', true, 'boolean')
  setMeta('ol-canUseClsiCache', true, 'boolean')
}

async function startServiceWorker(backend) {
  navigator.serviceWorker.addEventListener('message', async event => {
    if (event.data?.roomleaf !== 'request') return
    const { method, url, type, body } = event.data
    let response
    try {
      const request = new Response(body, { headers: type ? { 'content-type': type } : {} })
      const isForm = type?.startsWith('multipart/form-data')
      const form = isForm ? await request.formData() : undefined
      const data = !isForm && body?.byteLength ? await request.json().catch(() => undefined) : undefined
      response = await backend.handle(method, new URL(url), data, form)
    } catch (error) {
      console.error(`[roomleaf] ${method} ${url}`, error)
      response = new Response(JSON.stringify({ message: error.message }), { status: 500 })
    }
    response ||= new Response(null, { status: 404 })
    const out = response.status === 204 ? null : await response.arrayBuffer()
    event.ports[0].postMessage({ status: response.status, headers: [...response.headers], body: out }, out ? [out] : [])
  })
  const controlled = new Promise(resolve =>
    navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }))
  await navigator.serviceWorker.register(new URL('sw.js', base))
  if (!navigator.serviceWorker.controller) {
    // A hard reload bypasses the worker for this page load; reload normally once.
    const timedOut = await Promise.race([controlled, new Promise(r => setTimeout(r, 4000, 'late'))]) === 'late'
    if (timedOut) location.reload()
  }
  navigator.serviceWorker.startMessages()
}

// Links that would leave the page for the (non-existent) server become downloads.
function interceptDownloads(backend) {
  document.addEventListener('click', async event => {
    const link = event.target.closest?.('a[href]')
    if (!link) return
    const url = new URL(link.href, location.href)
    if (url.origin !== location.origin) return
    if (url.pathname === '/project' || url.pathname === '/') {
      event.preventDefault()
      location.href = base.href
      return
    }
    if (!/^\/(download\/)?project\//.test(url.pathname)) return
    event.preventDefault()
    const response = await backend.handle('GET', url)
    if (!response?.ok) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await response.blob())
    const name = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1]
    a.download = link.getAttribute('download') || decodeURIComponent(name || url.pathname.split('/').pop())
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  }, true)
}

// Sharing a room means handing over its code, so replace the invite-by-email dialog.
function interceptShare(code) {
  const dialog = document.createElement('dialog')
  dialog.className = 'roomleaf-share'
  dialog.setAttribute('aria-label', 'Share this room')
  dialog.innerHTML = `<h2>방 초대하기</h2><p>이 코드를 아는 사람은 누구나 이 논문을 고칠 수 있습니다.</p>
    <output>${prettyCode(code)}</output><div><button data-copy="code">코드 복사</button>
    <button data-copy="link">초대 링크 복사</button><button data-close>닫기</button></div>`
  document.body.append(dialog)
  dialog.addEventListener('click', async event => {
    const kind = event.target.dataset.copy
    if (event.target === dialog || 'close' in event.target.dataset) return dialog.close()
    if (!kind) return
    await navigator.clipboard.writeText(kind === 'code' ? prettyCode(code) : new URL(`./#${code}`, base).href)
    const label = event.target.textContent
    event.target.textContent = '복사됨'
    setTimeout(() => { event.target.textContent = label }, 1500)
  })
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button')
    if (!button || dialog.contains(button) || button.textContent.replace(/^\s*person_add\s*/, '').trim() !== 'Share') return
    event.preventDefault()
    event.stopPropagation()
    dialog.showModal()
  }, true)
}

const addScript = src => new Promise((resolve, reject) => {
  const el = document.createElement('script')
  Object.assign(el, { src: new URL(src, base).href, async: false, onload: resolve, onerror: reject })
  document.body.append(el)
})

async function main() {
  const code = normaliseCode(location.hash)
  const me = whoAmI()
  if (!code || !me.name) {
    location.replace(new URL(`./#${code}`, base))
    return
  }
  const { db } = connect()
  const store = new RoomStore(db, code)
  let meta, tree
  try {
    [meta, tree] = await Promise.all([store.getMeta(), store.getTree()])
  } catch (error) {
    if (!/permission/i.test(error.message)) throw error
  }
  if (!meta) {
    location.replace(new URL(`./?wrong=1#${code}`, base))
    return
  }
  const engine = new Engine(new URL('tex/', base), window.ROOMLEAF.texPack, `roomleaf:aux:${code}`)
  const backend = new Backend({ store, engine, me, code, meta, tree })
  // With a saved PDF to show, TeX can wait until that has arrived.
  backend.last = store.getLast().catch(() => null)
  backend.last.then(last => {
    if (!last) engine.warmUp().catch(error => console.error('[roomleaf] TeX engine', error))
  })
  document.title = meta.name
  describePage(backend, me)
  await startServiceWorker(backend)
  interceptDownloads(backend)
  interceptShare(code)
  // The editor looks for a global socket.io v0 client.
  window.io = { version: '0.9', Transport: { websocket: class {} }, connect: () => backend.socket }
  window.metaAttributesCache = new Map()
  window.roomleaf = backend
  window.addEventListener('pagehide', () => store.clearPresence(backend.publicId))
  backend.start()
  for (const src of BUILD.scripts) addScript(src)
}

main().catch(error => {
  console.error(error)
  document.querySelector('.loading-screen-label').textContent = `Could not open the room: ${error.message}`
})
