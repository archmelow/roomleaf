// The front page: join a room with its code, or log in as the admin.
import { connect, normaliseCode, prettyCode, whoAmI } from './connect.js'
import { logIn, looksLikeAdmin } from './admin.js'
import { RoomStore } from './room-store.js'

const $ = id => document.getElementById(id)
const config = window.ROOMLEAF
const query = new URLSearchParams(location.search)
const fromLink = normaliseCode(location.hash)

if (looksLikeAdmin() && !query.size) location.replace(fromLink ? `editor.html#${fromLink}` : 'projects.html')
else document.documentElement.hidden = false

for (const id of ['name', 'admin-name']) $(id).value = whoAmI().name
$('admin-email').value = config.adminEmail
if (config.sourceUrl) Object.assign($('source'), { href: config.sourceUrl, hidden: false })
if (fromLink) $('code').value = prettyCode(fromLink)
if (query.has('wrong')) $('join-error').textContent = '그런 방이 없습니다. 코드를 다시 확인해 주세요.'

const wait = (form, on) => { for (const b of form.querySelectorAll('button')) b.disabled = on }

$('join-form').addEventListener('submit', async event => {
  event.preventDefault()
  const code = normaliseCode($('code').value)
  $('join-error').textContent = ''
  localStorage.setItem('roomleaf:name', $('name').value.trim())
  wait($('join-form'), true)
  const meta = await new RoomStore(connect().db, code).getMeta().catch(() => null)
  wait($('join-form'), false)
  if (!meta) $('join-error').textContent = '그런 방이 없습니다. 코드를 다시 확인해 주세요.'
  else location.href = `editor.html#${code}`
})

function showLoginError({ code = '', message = '' }) {
  let text = '이메일 또는 비밀번호가 맞지 않습니다.'
  if (/network/.test(code)) text = '연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'
  else if (/too-many-requests/.test(code)) text = '여러 번 틀려서 잠시 막혔습니다. 몇 분 뒤에 다시 해 주세요.'
  else if (/operation-not-allowed|configuration-not-found/.test(code)) text = 'Firebase의 Authentication에서 이메일/비밀번호 로그인을 켜 주세요.'
  else if (/permission/i.test(code + message) && !config.emulator) text = `로그인은 됐지만 데이터베이스가 막고 있습니다. Firebase의 Realtime Database 규칙에 적힌 이메일이 ${config.adminEmail}인지 확인해 주세요.`
  $('admin-error').textContent = text
}
if (query.has('denied')) {
  $('admin').open = true
  showLoginError({ message: 'permission' })
}

$('admin-form').addEventListener('submit', async event => {
  event.preventDefault()
  $('admin-error').textContent = ''
  wait($('admin-form'), true)
  try {
    await logIn($('admin-email').value.trim(), $('admin-code').value)
    localStorage.setItem('roomleaf:name', $('admin-name').value.trim())
    location.href = 'projects.html'
  } catch (error) {
    console.error(error)
    showLoginError(error)
    wait($('admin-form'), false)
  }
})
