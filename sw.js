// Routes the editor's API requests to the page itself, which answers them.
const API = /^\/(project|download\/project|user|system|error|event|spelling|tutorial|editingSession|api|tag|notifications)(\/|$)/
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== location.origin || event.request.mode === 'navigate') return
  if (!API.test(url.pathname) || !event.clientId) return
  event.respondWith(relay(event))
})
async function relay(event) {
  const client = await self.clients.get(event.clientId)
  if (!client) return Response.error()
  const { request } = event
  const body = ['GET', 'HEAD'].includes(request.method) ? null : await request.arrayBuffer()
  const { port1, port2 } = new MessageChannel()
  const answer = new Promise(resolve => { port1.onmessage = e => resolve(e.data) })
  client.postMessage(
    { roomleaf: 'request', method: request.method, url: request.url, type: request.headers.get('content-type'), body },
    [port2]
  )
  const { status, headers, body: out } = await answer
  return new Response(out, { status, headers })
}
