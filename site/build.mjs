import { createHash } from 'node:crypto'
// Assembles dist/: the compiled Overleaf editor + our browser-side backend.
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
const here = import.meta.dirname
const web = path.join(here, '../build/web')
const tex = path.join(here, '../vendor/busytex')
const dist = path.join(here, 'dist')
const manifest = JSON.parse(fs.readFileSync(path.join(web, 'manifest.json')))
const strip = p => p.replace(/^\//, '')
const ide = manifest.entrypoints['pages/ide'].assets
const list = manifest.entrypoints['pages/project-list'].assets
const css = [...manifest.entrypoints['main-style'].assets.css, ...ide.css].map(strip)
const lib = prefix => { // e.g. js/libs/mathjax-3.2.2
  const [dir, stem] = [path.dirname(prefix), path.basename(prefix)]
  return `${dir}/${fs.readdirSync(path.join(web, dir)).find(f => f.startsWith(stem))}`
}
const BUILD = {
  scripts: ide.js.map(strip),
  projects: { scripts: list.js.map(strip) },
  mathjax: `${lib('js/libs/mathjax-')}/tex-svg.js`,
  dictionaries: `js/dictionaries/${fs.readdirSync(path.join(web, 'js/dictionaries'))[0]}/`,
}
if (process.argv.includes('--full') || !fs.existsSync(path.join(dist, 'js'))) {
  fs.rmSync(dist, { recursive: true, force: true })
  fs.cpSync(web, dist, {
    recursive: true,
    filter: f => !/libs\/pyodide|\/sre\/mathmaps|\.map$|manifest\.json$/.test(f)
      && !(/js\/dictionaries\/[^/]+\/.+/.test(f) && !/\/(en_US|en_GB|en)[^/]*$|LICENSE|README/i.test(f)),
  })
  for (const f of fs.readdirSync(path.join(dist, 'stylesheets'), { recursive: true })) {
    if (!f.endsWith('.css')) continue
    const file = path.join(dist, 'stylesheets', f)
    const up = '../'.repeat(f.split(path.sep).length)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/url\((['"]?)\/(?!\/)/g, `url($1${up}`))
  }
  // Upstream assumes it is served from the domain root; Pages serves a sub-path.
  for (const f of fs.readdirSync(path.join(dist, 'js'), { recursive: true })) {
    if (!f.endsWith('.js') || /^(libs|dictionaries|pdfjs-dist)/.test(f)) continue
    const file = path.join(dist, 'js', f)
    const before = fs.readFileSync(file, 'utf8')
    const after = before
      .replace(/new URL\("\/"\+(\w+)\.u\((\d+)\),\1\.b\)/g, 'new URL($1.p+$1.u($2))')
      .replace(/(\w)\.p="\/"/g, '$1.p=new URL("../",self.location.href).href')
      .replace(/"\/((?:js|fonts|images)\/pdfjs-dist\/[^"]*)"/g, 'new URL("$1",document.baseURI).href')
    if (after !== before) fs.writeFileSync(file, after)
  }
  // Overleaf's name and logo are trademarks: the AGPL covers only the code.
  const logo = fs.readFileSync(path.join(here, 'logo.svg'), 'utf8')
  for (const f of fs.readdirSync(path.join(dist, 'images'))) {
    if (/^overleaf-.*\.svg$/.test(f)) fs.writeFileSync(path.join(dist, 'images', f), logo)
    if (/^overleaf-.*\.png$/.test(f)) fs.rmSync(path.join(dist, 'images', f))
  }
  fs.mkdirSync(path.join(dist, 'tex'))
  for (const f of ['busytex.js', 'busytex_biber.js', 'busytex_pipeline.js', 'busytex_worker.js', 'busytex.wasm.gz']) fs.copyFileSync(path.join(tex, f), path.join(dist, 'tex', f))
  const wasm = createHash('sha1').update(fs.readFileSync(path.join(tex, 'busytex.wasm.gz'))).digest('hex').slice(0, 8)
  const worker = path.join(dist, 'tex/busytex_worker.js')
  fs.writeFileSync(worker, fs.readFileSync(worker, 'utf8').replace('__WASM__', wasm))
  fs.cpSync(path.join(here, '../texpack/out'), path.join(dist, 'tex'), { recursive: true })
}
for (const f of fs.readdirSync(path.join(here, 'static'))) fs.cpSync(path.join(here, 'static', f), path.join(dist, f), { recursive: true })
const home = path.join(dist, 'index.html')
fs.writeFileSync(home, fs.readFileSync(home, 'utf8').replace('<!--LOGO-->', fs.readFileSync(path.join(here, 'logo.svg'), 'utf8').trim()))
const mainCss = manifest.entrypoints['main-style'].assets.css.map(strip)
for (const [file, sheets] of [['editor.html', css], ['projects.html', [...mainCss, ...(list.css || []).map(strip)]]]) {
  const page = path.join(dist, file)
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('<!--STYLES-->', sheets.map(c => `<link rel="stylesheet" href="${c}">`).join('\n')))
}
await build({
  entryPoints: ['src/editor.js', 'src/home.js', 'src/projects.js'],
  absWorkingDir: here, bundle: true, minify: true, format: 'iife', target: 'es2022', outdir: path.join(dist, 'roomleaf'),
  plugins: [{ name: 'build-info', setup(b) {
    b.onResolve({ filter: /^roomleaf:build$/ }, () => ({ path: 'build', namespace: 'info' }))
    b.onLoad({ filter: /.*/, namespace: 'info' }, () => ({ contents: JSON.stringify(BUILD), loader: 'json' }))
  } }],
})
console.log(BUILD)

// Absolute paths of the machine that compiled Overleaf end up in its bundles; drop them.
const BUILD_ROOT = path.resolve(here, '../vendor/overleaf')
for (const file of fs.readdirSync(path.join(dist, 'js'), { recursive: true })) {
  const at = path.join(dist, 'js', file)
  if (!at.endsWith('js') || fs.statSync(at).isDirectory()) continue
  const code = fs.readFileSync(at, 'utf8')
  if (code.includes(BUILD_ROOT)) fs.writeFileSync(at, code.replaceAll(BUILD_ROOT, '/overleaf'))
}
fs.writeFileSync(path.join(dist, '.nojekyll'), '')
