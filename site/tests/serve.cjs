// Serves dist/ under /roomleaf/ like GitHub Pages would, with the emulator config.
const http = require('http'), fs = require('fs'), path = require('path')
const dist = path.join(__dirname, '../dist')
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' }
const config = `window.ROOMLEAF={firebase:{apiKey:'x',projectId:'demo',databaseURL:'http://127.0.0.1:9123?ns=demo'},emulator:{host:'127.0.0.1',port:9123,adminCode:'test-admin'},adminEmail:'admin@archmelow.github.io',texPack:'texlive'}`
const RATE = Number(process.env.RATE || 0)
let free = 0
http.createServer((q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0])
  if (!p.startsWith('/roomleaf/')) { console.log('404', q.method, p); r.writeHead(404); return r.end() }
  if (p === '/roomleaf/config.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(config) }
  let f = path.join(dist, p.slice(10) || 'index.html')
  if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { console.log('404', q.method, p); r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream', 'content-length': fs.statSync(f).size })
  const body = fs.createReadStream(f)
  if (!RATE) return body.pipe(r)
  // Share RATE bytes/s between all downloads, to imitate a home connection.
  body.on('data', chunk => {
    body.pause()
    free = Math.max(free, Date.now() + 20) + (chunk.length / RATE) * 1000
    setTimeout(() => { r.write(chunk); body.resume() }, free - Date.now())
  }).on('end', () => setTimeout(() => r.end(), free - Date.now()))
}).listen(Number(process.env.PORT || 9124), '127.0.0.1', () => console.log('serving'))
