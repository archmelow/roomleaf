// What both Overleaf pages (editor, project list) need from us.
import { loadSettings } from './backend.js'

export const base = new URL('.', location.href)

export function setMeta(name, value, type) {
  const el = document.createElement('meta')
  el.name = name
  if (type) el.dataset.type = type
  if (type === 'boolean') { if (value) el.setAttribute('content', '') }
  else el.content = type === 'json' || type === 'number' ? JSON.stringify(value) : value
  document.head.append(el)
}

export const overallThemes = [
  { name: 'System', val: 'system', path: '' }, { name: 'Dark', val: '', path: '' }, { name: 'Light', val: 'light-', path: '' },
]

export const userSettings = () => ({
  mode: 'default', editorTheme: 'textmate', editorLightTheme: 'textmate', editorDarkTheme: 'overleaf_dark',
  fontSize: 12, autoComplete: true, autoPairDelimiters: true, pdfViewer: 'pdfjs', syntaxValidation: true,
  previewTabs: false, fontFamily: 'lucida', lineHeight: 'normal', overallTheme: 'light-', mathPreview: true,
  breadcrumbs: true, editorTabs: true, nonBlinkingCursor: false, darkModePdf: false, floatingMenu: true,
  ...loadSettings(),
})

export const exposedSettings = () => ({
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
  ieeeBrandId: 15, // must differ from "no brand", or the page takes itself for IEEE's
})

// Requests to Overleaf's server come back here through the service worker.
export async function startServiceWorker(backend) {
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

// Saves an answer of the backend as a file.
export async function saveResponse(response, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await response.blob())
  const given = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1]
  a.download = name || decodeURIComponent(given || 'download')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

export const addScript = src => new Promise((resolve, reject) => {
  const el = document.createElement('script')
  Object.assign(el, { src: new URL(src, base).href, async: false, onload: resolve, onerror: reject })
  document.body.append(el)
})
