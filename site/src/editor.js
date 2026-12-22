import { connect, normaliseCode, prettyCode, whoAmI } from './connect.js'
import { RoomStore } from './room-store.js'
import { Backend } from './backend.js'
import { base, setMeta, overallThemes, userSettings, exposedSettings, startServiceWorker, saveResponse, addScript } from './page.js'
import { adminSession, looksLikeAdmin } from './admin.js'
import { changeCode } from './import.js'
import { addAutopilot } from './autopilot.js'
import { Engine } from './engine.js'
import BUILD from 'roomleaf:build' // file names of the compiled Overleaf editor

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
  const theme = (name, dark) => ({ name, dark })
  const data = {
    'ol-i18n': { currentLangCode: 'en' },
    'ol-ExposedSettings': exposedSettings(),
    'ol-splitTestVariants': {}, 'ol-splitTestInfo': {}, 'ol-ab': {}, 'ol-userSettings': userSettings(),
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
    'ol-overallThemes': overallThemes,
  }
  for (const [k, v] of Object.entries(text)) setMeta(k, v)
  for (const [k, v] of Object.entries(data)) setMeta(k, v, 'json')
  setMeta('ol-maxDocLength', 2 * 1024 * 1024, 'number')
  setMeta('ol-maxReconnectGracefullyIntervalMs', 45000, 'number')
  setMeta('ol-otMigrationStage', 0, 'number')
  setMeta('ol-useShareJsHash', true, 'boolean')
  setMeta('ol-canUseClsiCache', true, 'boolean')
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
    await saveResponse(response, link.getAttribute('download'))
  }, true)
}

// Sharing a room means handing over its code, so replace the invite-by-email dialog.
function interceptShare(code, store) {
  const dialog = document.createElement('dialog')
  dialog.className = 'roomleaf-share'
  dialog.setAttribute('aria-label', 'Share this room')
  dialog.innerHTML = `<h2>방 초대하기</h2><p>이 코드를 아는 사람은 누구나 이 논문을 고칠 수 있습니다.</p>
    <output>${prettyCode(code)}</output><div><button data-copy="code">코드 복사</button>
    <button data-copy="link">초대 링크 복사</button>${looksLikeAdmin() ? '<button data-renew>코드 바꾸기</button>' : ''}<button data-close>닫기</button></div>`
  document.body.append(dialog)
  dialog.addEventListener('click', async event => {
    const kind = event.target.dataset.copy
    if (event.target === dialog || 'close' in event.target.dataset) return dialog.close()
    if ('renew' in event.target.dataset && confirm('코드를 바꿀까요? 지금 코드와 초대 링크로는 더 이상 들어올 수 없습니다.')) {
      event.target.disabled = true
      event.target.textContent = '바꾸는 중…'
      location.replace(`editor.html#${await changeCode(store.db, code)}`)
      location.reload()
      return
    }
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

async function main() {
  const code = normaliseCode(location.hash)
  if (!whoAmI().name && looksLikeAdmin()) localStorage.setItem('roomleaf:name', '관리자')
  const me = whoAmI()
  if (!code || !me.name) {
    location.replace(new URL(`./#${code}`, base))
    return
  }
  const db = await adminSession() || connect().db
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
  interceptShare(code, store)
  // The editor looks for a global socket.io v0 client.
  window.io = { version: '0.9', Transport: { websocket: class {} }, connect: () => backend.socket }
  window.metaAttributesCache = new Map()
  window.roomleaf = backend
  window.roomleafDownload = url => {
    if (!/^\/(download\/)?project\/[^/]+\/./.test(url)) return false
    backend.handle('GET', new URL(url, location.origin)).then(r => r?.ok && saveResponse(r))
    return true
  }
  window.addEventListener('pagehide', () => store.clearPresence(backend.publicId))
  backend.start()
  addAutopilot(store, me)
  for (const src of BUILD.scripts) addScript(src)
}

main().catch(error => {
  console.error(error)
  document.querySelector('.loading-screen-label').textContent = `Could not open the room: ${error.message}`
})
