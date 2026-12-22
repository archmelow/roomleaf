// The button beside Share that lets Claude write on its own, and what Claude is doing.
import { serverTimestamp } from 'firebase/database'
import { undoFlight } from './undo.js'

export function addAutopilot(store, me) {
  let flight = null, status = null, last = null
  const present = new Set()
  const box = document.createElement('div')
  box.className = 'roomleaf-autopilot'
  box.innerHTML = '<span role="status"></span><button type="button" aria-pressed="false">Autopilot</button><button type="button" hidden>되돌리기</button>'
  const [label, button, undo] = box.children

  const dialog = document.createElement('dialog')
  dialog.className = 'roomleaf-share'
  dialog.setAttribute('aria-label', 'Autopilot')
  dialog.innerHTML = `<form method="dialog"><h2>Autopilot 켜기</h2>
    <p>Claude가 묻지 않고 알아서 논문을 이어서 씁니다. 고친 내용은 바로 본문에 들어갑니다. 언제든 끌 수 있고, 끈 뒤에 "되돌리기"를 누르면 Claude가 쓴 것만 지워집니다.</p>
    <label>무엇을 맡길까요? (비워 두면 논문 전체를 다듬습니다)<textarea rows="3" maxlength="2000"></textarea></label>
    <div><button data-copy="code" value="go">시작</button><button value="">취소</button></div></form>`
  document.body.append(dialog)

  function show() {
    const here = present.size > 0
    undo.hidden = Boolean(flight) || !last?.from || Boolean(here && !last.to)
    undo.title = 'Autopilot이 마지막으로 켜져 있는 동안 Claude가 쓴 것을 지웁니다'
    button.setAttribute('aria-pressed', String(Boolean(flight)))
    button.textContent = flight ? 'Autopilot 끄기' : 'Autopilot'
    button.disabled = !here && !flight
    button.title = here ? '' : 'Claude가 지금 방에 없습니다'
    label.textContent = !here ? 'Claude 자리 비움'
      : status?.state === 'working' ? `Claude ${status.text}`
        : status?.state === 'waiting' ? 'Claude가 답을 기다립니다' : flight ? 'Claude 준비 중' : 'Claude 대기 중'
    label.dataset.state = here ? status?.state || 'idle' : 'away'
  }
  button.addEventListener('click', () => {
    if (flight) store.setAgent({ autopilot: null })
    else { dialog.returnValue = ''; dialog.showModal() }
  })
  undo.addEventListener('click', async () => {
    if (!confirm('Autopilot이 켜져 있는 동안 Claude가 쓴 것을 모두 되돌릴까요? 그사이 사람이 고친 것은 남습니다.')) return
    undo.disabled = true
    try {
      await undoFlight(store, last)
      await store.setAgent({ last: null })
    } catch (error) {
      console.error('[roomleaf] undo', error)
      alert(`되돌리지 못했습니다: ${error.message}`)
    }
    undo.disabled = false
  })
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'go') return
    const field = dialog.querySelector('textarea')
    store.setAgent({ autopilot: { by: me.name, goal: field.value.trim(), t: Date.now() }, last: { from: serverTimestamp() } })
    field.value = ''
  })

  store.watchAgent('autopilot', v => { flight = v; show() })
  store.watchAgent('last', v => { last = v; show() })
  store.watchAgent('status', v => { status = v; show() })
  store.watchPresence((id, p) => { if (p.uid === 'claude') { present.add(id); show() } }, id => { present.delete(id); show() })
  show()

  // Overleaf draws the toolbar itself, so put the button back whenever it was redrawn.
  const place = () => {
    if (box.isConnected) return
    const share = [...document.querySelectorAll('.ide-redesign-toolbar button')].find(b => /Share$/.test(b.textContent.trim()))
    const slot = share?.closest('.ide-redesign-toolbar-button-container') || share
    slot?.before(box)
  }
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true })
  place()
}
