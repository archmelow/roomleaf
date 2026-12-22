# Roomleaf

Overleaf's editor as a static site: one room per paper, joined with a room code. No server of ours.

- `../vendor/overleaf` – Overleaf CE source; the editor page is built with `webpack.config.roomleaf.js`
- `../vendor/busytex` – TeX Live 2026 in WebAssembly (pipeline and worker patched, `*.orig.js` are the originals)
- `../texpack` – the TeX Live files, cut into bundles. Bundle 0 holds what common papers open (`core.txt`, collected with
  `probe/learn.cjs`); any other file is fetched the first time TeX opens it. `unpack.cjs` + `tl/{sel,get,merge}.py` add
  packages from the official repository, `build.sh` packs them.
- `src/` – stand-in for Overleaf's server, backed by Firebase Realtime Database
- `database.rules.json` – who can read and write what
- `tools/roomleaf.mjs` – command line access, used by Claude

## Build

    node build.mjs --full      # everything into dist/ (omit --full when only src/ or static/ changed)
    npx esbuild src/cli.js --bundle --platform=node --format=esm --outfile=tools/roomleaf.mjs \
      --banner:js="import{createRequire}from'node:module';const require=createRequire(import.meta.url);"

## Deploy

1. Firebase console: create a project (free Spark plan) and a Realtime Database in locked mode; paste in
   `database.rules.json`.
2. Authentication > Email/Password: enable it, and add the user `admin@archmelow.github.io`. Its password is the admin code.
   Do this before publishing the site.
3. Project settings > web app: copy the configuration into `static/config.js` and into `tools/config.json`
   (`{"firebase": {...}, "adminEmail": "admin@archmelow.github.io"}`).
4. Set `sourceUrl` in `static/config.js` (the AGPL requires offering the source), rebuild, publish `dist/` to GitHub Pages.

## Claude / command line

    node tools/roomleaf.mjs pull CODE DIR            # download a room
    node tools/roomleaf.mjs push CODE DIR [--delete] # merge local edits back into the live room
    ROOMLEAF_ADMIN=<admin code> node tools/roomleaf.mjs list
    ROOMLEAF_ADMIN=<admin code> node tools/roomleaf.mjs create "Paper name" [DIR]

## Opening quickly

The latest PDF is kept in the room (`last`, `pdfs/`) and shown at once; TeX starts behind it, and compiles again by itself
if the paper changed since.

## Tests

`bash up.sh` starts the Firebase emulator and the site locally (the browser tests are not part of this repository).

Not implemented: version history, track changes and comments, git/Dropbox sync, biber.
XeLaTeX with named fonts is slow the first time, because it reads every font. `\mathbbm` is drawn with the doublestroke font.
