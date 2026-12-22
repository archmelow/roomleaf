// TeX Live file system for the browser. The files most papers need arrive in
// one "core" bundle; every other file is listed with its real size and is
// fetched, as part of a small bundle, the first time TeX opens it.
(() => {
  const PIPELINE = BusytexPipeline
  const base = new URL('.', self.location.href)
  const CACHE = 'roomleaf-tex-__VERSION__'
  const url = i => new URL(`pack/${i}.gz`, base).href
  const loaded = new Map() // bundle number -> Uint8Array
  self.roomleafOpened = new Set()

  const inflate = async response =>
    new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())

  async function download(address, cache) {
    const hit = await cache?.match(address)
    if (hit) return inflate(hit)
    for (let tries = 1; ; tries++) {
      try {
        const response = await fetch(address)
        if (!response.ok) throw new Error(`could not download ${address}`)
        const packed = await response.arrayBuffer()
        if (cache) cache.put(address, new Response(packed)).catch(() => {})
        return await inflate(new Response(packed))
      } catch (error) {
        if (tries === 3) throw error
        await new Promise(resolve => setTimeout(resolve, 500 * tries))
      }
    }
  }

  const prefetch = async (i, cache) => loaded.set(i, await download(url(i), cache))

  // TeX cannot wait for a promise, so this one has to be synchronous.
  function fetchNow(i) {
    const request = new XMLHttpRequest()
    request.open('GET', url(i), false)
    request.responseType = 'arraybuffer'
    request.send()
    if (request.status !== 200) throw new Error(`could not download ${url(i)}`)
    const packed = new Uint8Array(request.response)
    loaded.set(i, fflate.gunzipSync(packed))
    // Remembered bundles are prefetched at the next start.
    self.caches?.open(CACHE).then(cache => cache.put(url(i), new Response(packed))).catch(() => {})
  }

  const ready = (async () => {
    const cache = await self.caches?.open(CACHE).catch(() => null)
    for (const name of await self.caches?.keys() ?? []) if (name.startsWith('roomleaf-tex-') && name !== CACHE) caches.delete(name)
    const remembered = cache ? (await cache.keys()).map(r => Number(r.url.match(/pack\/(\d+)\.gz$/)?.[1])).filter(i => i > 0) : []
    const index = download(new URL('pack/index-__VERSION__.json.gz', base).href, cache).then(b => JSON.parse(new TextDecoder().decode(b)))
    await Promise.all([prefetch(0, cache), ...remembered.map(i => prefetch(i, cache).catch(() => {}))])
    return index
  })()

  function mount(Module, { dirs, files }) {
    const { FS } = Module
    for (const dir of dirs) FS.mkdirTree(dir)
    let ops = null
    for (const [dir, name, size, bundle, offset] of files) {
      const node = FS.createFile(dirs[dir], name, {}, true, true)
      const load = () => {
        if (!loaded.has(bundle)) fetchNow(bundle)
        self.roomleafOpened.add(`${dirs[dir]}/${name}`)
        node.contents = loaded.get(bundle).subarray(offset, offset + size)
        node.stream_ops = original
      }
      const original = node.stream_ops
      ops ||= Object.keys(original)
      node.contents = null
      node.usedBytes = size
      node.stream_ops = Object.fromEntries(ops.map(op => [op, (...args) => {
        if (node.contents === null) load()
        return original[op](...args)
      }]))
    }
  }

  if (!PIPELINE.preRun) PIPELINE.preRun = []
  PIPELINE.preRun.push(Module => {
    Module.addRunDependency('texlive')
    ready.then(index => {
      mount(Module, index)
      Module.removeRunDependency('texlive')
    }, error => self.postMessage({ exception: error.message }))
  })
})()
