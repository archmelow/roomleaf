// The admin's page: Overleaf's own project list, with every room as a project.
import { ref, get, set, update, remove } from 'firebase/database'
import { zipSync } from 'fflate'
import { newCode, whoAmI } from './connect.js'
import { adminSession, forgetAdmin, logOut } from './admin.js'
import { Backend } from './backend.js'
import { RoomStore, newId } from './room-store.js'
import { createRoom, copyRoom, deleteRoom, unzip } from './import.js'
import { base, setMeta, overallThemes, userSettings, exposedSettings, startServiceWorker, saveResponse, addScript } from './page.js'
import BUILD from 'roomleaf:build'

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const noContent = () => new Response(null, { status: 204 })
const TAGS = '_tags' // kept beside the rooms in the admin-only index

const starter = name => `\\documentclass{article}
\\usepackage{graphicx}
\\title{${name.replace(/[\\{}$&#^_%~]/g, '')}}
\\author{}
\\begin{document}
\\maketitle

\\section{Introduction}

\\end{document}
`

class Projects {
  constructor(db, me) {
    Object.assign(this, { db, me })
    this.owner = { id: me.id, email: window.ROOMLEAF.adminEmail, firstName: me.name, lastName: '' }
  }

  async load() {
    const { [TAGS]: tags = {}, ...index } = (await get(ref(this.db, 'index'))).val() || {}
    const projects = await Promise.all(Object.entries(index).map(async ([id, entry]) => {
      const meta = await new RoomStore(this.db, id).getMeta()
      return meta && {
        id, name: meta.name, owner: this.owner, accessLevel: 'owner', source: 'owner',
        lastUpdated: new Date(meta.updated || meta.created || entry.created).toISOString(),
        lastUpdatedBy: meta.updatedBy && meta.updatedBy !== this.me.name
          ? { id: meta.updatedBy, email: '', firstName: meta.updatedBy, lastName: '' } : this.owner,
        archived: Boolean(entry.archived), trashed: Boolean(entry.trashed),
      }
    }))
    this.list = projects.filter(Boolean).sort((a, b) => (a.lastUpdated < b.lastUpdated ? 1 : -1))
    this.tags = Object.entries(tags).map(([_id, t]) => ({
      _id, user_id: this.me.id, name: t.name, color: t.color, project_ids: Object.keys(t.projects || {}),
    }))
  }

  async room(id) {
    const store = new RoomStore(this.db, id)
    const [meta, tree] = await Promise.all([store.getMeta(), store.getTree()])
    return new Backend({ store, engine: null, me: this.me, code: id, meta, tree })
  }

  created(room) {
    const { id, email } = this.owner
    return json({
      project_id: room.code, name: room.name, lastUpdated: new Date().toISOString(), owner_ref: id,
      owner: { _id: id, id, email, first_name: this.me.name, last_name: '' },
    })
  }

  async handle(method, url, body, form) {
    const path = url.pathname
    if (path === '/api/project') {
      await this.load()
      return json({ totalSize: this.list.length, projects: this.list })
    }
    if (path === '/system/messages') return json([])
    if (path === '/user/settings') {
      localStorage.setItem('roomleaf:settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('roomleaf:settings') || '{}'), ...body }))
      return noContent()
    }
    if (path === '/project/new' && method === 'POST') {
      const name = String(body.projectName || '').trim()
      if (!name) return json({ message: 'Please enter a name' }, 400)
      return this.created(await createRoom(this.db, { name, files: { 'main.tex': new TextEncoder().encode(starter(name)) } }))
    }
    if (path === '/project/new/upload') return this.upload(form)
    const tag = path.match(/^\/tag(?:\/([^/]+))?(?:\/(.+))?$/)
    if (tag) return this.changeTag(method, tag[1], tag[2], body)
    const project = path.match(/^\/project\/([^/]+)(?:\/(.+))?$/)
    if (project) return this.changeProject(method, project[1], project[2], body)
    return noContent() // analytics and the like
  }

  async upload(form) {
    const file = form.get('qqfile')
    const code = newCode()
    let files
    try { files = unzip(new Uint8Array(await file.arrayBuffer())) } catch { return json({ success: false, error: 'invalid_zip_file' }, 422) }
    if (!Object.keys(files).length) return json({ success: false, error: 'empty_zip_file' }, 422)
    try {
      const fallback = String(form.get('name') || file.name).replace(/\.zip$/i, '')
      const room = await createRoom(this.db, { files, code, fallback })
      return json({ success: true, project_id: room.code })
    } catch (error) {
      console.error('[roomleaf] upload', error)
      await deleteRoom(this.db, code).catch(() => {})
      return json({ success: false, error: error.message }, 422)
    }
  }

  async changeProject(method, id, action, body) {
    const entry = ref(this.db, `index/${id}`)
    switch (`${method} ${action || ''}`) {
      case 'POST rename':
        await new RoomStore(this.db, id).updateMeta({ name: body.newProjectName })
        return noContent()
      case 'POST clone': return this.created(await copyRoom(this.db, id, { name: body.projectName }))
      case 'POST archive': await update(entry, { archived: true, trashed: null }); return noContent()
      case 'DELETE archive': await update(entry, { archived: null }); return noContent()
      case 'POST trash': await update(entry, { trashed: true, archived: null }); return noContent()
      case 'DELETE trash': await update(entry, { trashed: null }); return noContent()
      case 'DELETE ': await deleteRoom(this.db, id); return noContent()
      case 'POST compile': { // "Download PDF": the one the room keeps
        const last = await new RoomStore(this.db, id).getLast()
        return json(last ? { status: 'success', compileGroup: 'standard', outputFiles: [{ path: 'output.pdf', build: last.build }] }
          : { status: 'failure', outputFiles: [] })
      }
      default: return json({ message: 'Not available in Roomleaf' }, 404)
    }
  }

  async changeTag(method, id, action, body) {
    const at = path => ref(this.db, `index/${TAGS}/${path}`)
    if (!id) {
      const tag = { name: body.name, color: body.color || null }
      const _id = newId()
      await set(at(_id), tag)
      return json({ _id, user_id: this.me.id, project_ids: [], ...tag })
    }
    if (method === 'DELETE' && !action) await remove(at(id))
    else if (action === 'edit') await update(at(id), { name: body.name, color: body.color || null })
    else if (action === 'projects') await update(at(`${id}/projects`), Object.fromEntries(body.projectIds.map(p => [p, true])))
    else if (action === 'projects/remove') await update(at(`${id}/projects`), Object.fromEntries(body.projectIds.map(p => [p, null])))
    else if (action?.startsWith('project/')) await remove(at(`${id}/projects/${action.slice(8)}`))
    return noContent()
  }

  // Addresses the page wants to open that are really files. True when taken.
  download(address) {
    const url = new URL(address, location.origin)
    const failed = error => { console.error(error); alert(`내려받지 못했습니다: ${error.message}`) }
    let id = url.pathname.match(/^\/project\/([^/]+)\/download\/zip$/)?.[1]
    if (id) {
      this.room(id).then(room => room.zip()).then(saveResponse).catch(failed)
      return true
    }
    id = url.pathname.match(/^\/download\/project\/([^/]+)\/build\//)?.[1]
    if (id) {
      this.room(id).then(async room => {
        const pdf = await room.savedPdf()
        await saveResponse(new Response(pdf, { headers: { 'content-type': 'application/pdf' } }), `${room.meta.name}.pdf`)
      }).catch(failed)
      return true
    }
    if (url.pathname !== '/project/download/zip') return false
    Promise.all(url.searchParams.get('project_ids').split(',').map(async code => {
      const room = await this.room(code)
      return [`${room.meta.name.replace(/[/\\]/g, '-')}-${code.slice(0, 4)}.zip`, new Uint8Array(await (await room.zip()).arrayBuffer())]
    })).then(zips => saveResponse(new Response(zipSync(Object.fromEntries(zips), { level: 0 })), 'papers.zip')).catch(failed)
    return true
  }
}

function describePage({ list, tags, me, owner }) {
  const user = { id: me.id, email: owner.email, first_name: me.name, last_name: '', features: {}, featureSwitches: {}, refProviders: {}, inactiveTutorials: [], isAdmin: false }
  for (const [k, v] of Object.entries({
    'ol-csrfToken': '', 'ol-baseAssetPath': base.href, 'ol-usersEmail': owner.email, 'ol-user_id': me.id,
  })) setMeta(k, v)
  for (const [k, v] of Object.entries({
    'ol-i18n': { currentLangCode: 'en' }, 'ol-ExposedSettings': exposedSettings(), 'ol-splitTestVariants': {}, 'ol-splitTestInfo': {}, 'ol-ab': {},
    'ol-userSettings': userSettings(), 'ol-overallThemes': overallThemes, 'ol-user': user, 'ol-notifications': [], 'ol-notificationsInstitution': [],
    'ol-userEmails': [], 'ol-allInReconfirmNotificationPeriods': [], 'ol-userAffiliations': [], 'ol-tags': tags, 'ol-portalTemplates': [],
    'ol-inactiveTutorials': [], 'ol-groupSubscriptionsPendingEnrollment': [],
    'ol-prefetchedProjectsBlob': { totalSize: list.length, projects: list },
    'ol-navbar': {
      title: 'Roomleaf', canDisplayAdminMenu: false, canDisplayAdminRedirect: false, canDisplaySplitTestMenu: false,
      canDisplaySurveyMenu: false, canDisplayScriptLogMenu: false, enableUpgradeButton: false, suppressNavbarRight: false, suppressNavContentLinks: true,
      showSubscriptionLink: false, showSignUpLink: false, currentUrl: '/project', sessionUser: { email: owner.email }, items: [],
    },
    'ol-footer': { showThinFooter: true, translatedLanguages: { en: 'English' }, leftItems: [], rightItems: [] },
  })) setMeta(k, v, 'json')
}

// The parts of the page that would go to other pages of Overleaf's server.
function interceptLinks() {
  document.addEventListener('submit', async event => {
    if (new URL(event.target.action, location.href).pathname !== '/logout') return
    event.preventDefault()
    await logOut()
    location.href = './'
  }, true)
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]')
    if (!link) return
    const { origin, pathname } = new URL(link.href, location.href)
    if (origin !== location.origin || pathname.startsWith(base.pathname)) return
    event.preventDefault()
    if (pathname === '/user/settings') {
      const name = prompt('함께 쓰는 사람에게 보일 이름', whoAmI().name)?.trim()
      if (name) { localStorage.setItem('roomleaf:name', name); location.reload() }
    } else if (pathname === '/' || pathname === '/project') location.reload()
  }, true)
  // Folders of the list would become addresses of their own; stay on this page.
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method].bind(history)
    history[method] = (state, title) => original(state, title, location.pathname)
  }
}

async function main() {
  const db = await adminSession()
  if (!db) {
    forgetAdmin()
    location.replace('./')
    return
  }
  if (!whoAmI().name) localStorage.setItem('roomleaf:name', '관리자')
  const projects = new Projects(db, whoAmI())
  try {
    await projects.load()
  } catch (error) {
    if (!/permission/i.test(error.message)) throw error
    forgetAdmin()
    location.replace('./?denied=1')
    return
  }
  describePage(projects)
  await startServiceWorker(projects)
  interceptLinks()
  window.metaAttributesCache = new Map()
  window.roomleafDownload = url => projects.download(url)
  for (const src of BUILD.projects.scripts) addScript(src)
}

main().catch(error => {
  console.error(error)
  document.getElementById('project-list-root').textContent = `Could not open the list: ${error.message}`
})
