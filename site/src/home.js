import { ref, get, set, update } from 'firebase/database'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import { connect, normaliseCode, prettyCode, newCode, whoAmI } from './connect.js'
import { RoomStore } from './room-store.js'

const $ = id => document.getElementById(id)
const config = window.ROOMLEAF
let db = null
const database = () => (db ||= connect().db)

$('name').value = whoAmI().name
$('admin-email').textContent = config.adminEmail
if (config.sourceUrl) Object.assign($('source'), { href: config.sourceUrl, hidden: false })
const fromLink = normaliseCode(location.hash)
if (fromLink) $('code').value = prettyCode(fromLink)
if (new URLSearchParams(location.search).has('wrong')) $('join-error').textContent = '그런 방이 없습니다. 코드를 다시 확인해 주세요.'

$('join-form').addEventListener('submit', async event => {
  event.preventDefault()
  const code = normaliseCode($('code').value)
  $('join-error').textContent = ''
  localStorage.setItem('roomleaf:name', $('name').value.trim())
  const meta = await new RoomStore(database(), code).getMeta().catch(() => null)
  if (!meta) $('join-error').textContent = '그런 방이 없습니다. 코드를 다시 확인해 주세요.'
  else location.href = `editor.html#${code}`
})

// The admin code is the password of the single admin account; the database
// rules, not this page, decide what it can reach.
$('admin-form').addEventListener('submit', async event => {
  event.preventDefault()
  $('admin-error').textContent = ''
  const code = $('admin-code').value
  try {
    if (config.emulator) db = connect({ mockUserToken: { sub: 'admin', email: code === config.emulator.adminCode ? config.adminEmail : 'nobody@example.com' } }).db
    else {
      database()
      await signInWithEmailAndPassword(getAuth(), config.adminEmail, code)
    }
    await listRooms()
    $('admin-form').hidden = $('admin-help').hidden = true
    $('admin-panel').hidden = false
  } catch (error) {
    console.error(error)
    $('admin-error').textContent = adminError(error)
  }
})

function adminError({ code = '', message = '' }) {
  if (/network/.test(code)) return '연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'
  if (/too-many-requests/.test(code)) return '여러 번 틀려서 잠시 막혔습니다. 몇 분 뒤에 다시 해 주세요.'
  if (/operation-not-allowed|configuration-not-found/.test(code)) return 'Firebase의 Authentication에서 이메일/비밀번호 로그인을 켜 주세요.'
  if (/permission/i.test(code + message) && !config.emulator) return `코드는 맞지만 데이터베이스가 막고 있습니다. Firebase의 Realtime Database 규칙에 적힌 이메일이 ${config.adminEmail}인지 확인해 주세요.`
  return '관리자 코드가 맞지 않습니다.'
}

const TEMPLATE = `\\documentclass{article}
\\usepackage{graphicx}
\\title{TITLE}
\\author{}
\\begin{document}
\\maketitle

\\section{Introduction}

\\end{document}
`

$('create-form').addEventListener('submit', event => {
  event.preventDefault()
  return attempt(async () => {
    const name = $('new-name').value.trim()
    const code = newCode()
    await set(ref(db, `index/${code}`), { created: Date.now() })
    await set(ref(db, `rooms/${code}/meta`), { name, compiler: 'pdflatex', created: Date.now() })
    const store = new RoomStore(db, code)
    const rootDoc = await store.addDoc('main.tex', 'root', TEMPLATE.replace('TITLE', () => name.replace(/[\\{}$&#^_%~]/g, '')))
    await store.updateMeta({ rootDoc })
    $('new-name').value = ''
    await listRooms()
  })
})

async function attempt(action) {
  $('admin-error').textContent = ''
  try {
    await action()
  } catch (error) {
    console.error(error)
    $('admin-error').textContent = `실패했습니다: ${error.message}`
  }
}

function button(label, className, onClick) {
  const el = document.createElement('button')
  Object.assign(el, { textContent: label, className, type: 'button' })
  el.addEventListener('click', async () => {
    el.disabled = true
    await onClick(el)
    el.disabled = false
  })
  return el
}

async function listRooms() {
  const index = (await get(ref(db, 'index'))).val() || {}
  const rooms = await Promise.all(Object.keys(index).map(async code => ({
    code, created: index[code].created, name: (await new RoomStore(db, code).getMeta())?.name || '(이름 없음)',
  })))
  rooms.sort((a, b) => b.created - a.created)
  $('rooms').replaceChildren(...rooms.map(row))
}

function row({ code, name, created }) {
  const tr = document.createElement('tr')
  const cell = (...content) => { const td = tr.insertCell(); td.append(...content); return td }
  const link = Object.assign(document.createElement('a'), { textContent: name, href: `editor.html#${code}` })
  link.addEventListener('click', () => { if (!whoAmI().name) localStorage.setItem('roomleaf:name', $('name').value.trim() || '관리자') })
  cell(link)
  cell(Object.assign(document.createElement('code'), { textContent: prettyCode(code) }))
  cell(new Date(created).toLocaleDateString('ko-KR'))
  cell(
    button('초대 링크 복사', 'plain', async el => {
      await navigator.clipboard.writeText(new URL(`./#${code}`, location.href).href)
      el.textContent = '복사됨'
      setTimeout(() => { el.textContent = '초대 링크 복사' }, 1500)
    }),
    button('코드 바꾸기', 'plain', () => confirm(`"${name}"의 코드를 바꿀까요? 지금 코드로는 더 이상 들어올 수 없습니다.`) && attempt(() => changeCode(code, created))),
    button('삭제', 'plain danger', () => prompt(`되돌릴 수 없습니다. 삭제하려면 논문 이름을 그대로 입력하세요:\n${name}`) === name && attempt(async () => {
      await update(ref(db), { [`rooms/${code}`]: null, [`index/${code}`]: null })
      await listRooms()
    }))
  )
  return tr
}

// The code is the room's address, so a new code means moving the room.
async function changeCode(code, created) {
  const room = (await get(ref(db, `rooms/${code}`))).val()
  const next = newCode()
  const { blobs, pdfs, last, presence, ...rest } = room
  await set(ref(db, `index/${next}`), { created })
  await set(ref(db, `rooms/${next}`), rest)
  for (const [hash, blob] of Object.entries(blobs || {})) await set(ref(db, `rooms/${next}/blobs/${hash}`), blob)
  await update(ref(db), { [`rooms/${code}`]: null, [`index/${code}`]: null })
  await listRooms()
}
