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
    bash cli.sh                # tools/roomleaf.mjs from src/cli.js

## Deploy

1. Firebase console: create a project (free Spark plan) and a Realtime Database in locked mode; paste in
   `database.rules.json`.
2. Authentication > Email/Password: enable it, and add the user `admin@archmelow.github.io`. Its password is the admin password.
   Do this before publishing the site.
3. Project settings > web app: copy the configuration into `static/config.js` and into `tools/config.json`
   (`{"firebase": {...}, "adminEmail": "admin@archmelow.github.io"}`).
4. Set `sourceUrl` in `static/config.js` (the AGPL requires offering the source), rebuild, publish `dist/` to GitHub Pages.

## Claude / command line

    node tools/roomleaf.mjs live CODE DIR            # be in the room: DIR and the paper stay equal, as people type
    node tools/roomleaf.mjs say CODE "text"          # write in the room's chat (`chat CODE` reads it)
    node tools/roomleaf.mjs pdf CODE DIR             # the PDF and log somebody's browser made last
    node tools/roomleaf.mjs rm CODE PATH             # delete a file for everybody
    node tools/roomleaf.mjs pull CODE DIR            # or work apart, then
    node tools/roomleaf.mjs push CODE DIR [--delete] # merge local edits back
    ROOMLEAF_ADMIN=<admin password> node tools/roomleaf.mjs list
    node tools/roomleaf.mjs create paper.zip|DIR ["Paper name"]   # a new room from a project; prints its code

`create` uses an account of its own (`~/.config/roomleaf/agent.json`: `{"email", "password"}`), whose uid is in
`database.rules.json`. It may list the rooms and add new ones, but not delete them.

`node tools/roomleaf.mjs serve DIR` keeps Claude in every room (it needs the `claude` command, logged in). It answers the
chat, asks before decisions that belong to the authors and then waits, and writes on its own while Autopilot is on. It has
file tools only, confined to the paper of that room (`src/agent.js`). "되돌리기" takes back what a flight wrote (`src/undo.js`).
Anybody with a room's code can chat, and so uses the Claude plan of whoever runs `serve`.

The admin logs in once and gets Overleaf's project list (`projects.html`) with every room; upload a zip there to make one.
Overleaf's own files are changed only as in `overleaf.patch`; apply it before the webpack build.

## Opening quickly

The latest PDF is kept in the room (`last`, `pdfs/`) and shown at once; TeX starts behind it, and compiles again by itself
if the paper changed since.

## Tests

`bash up.sh` starts the Firebase emulator and the site locally (the browser tests are not part of this repository).

Not implemented: version history, track changes and comments, git/Dropbox sync, biber.
XeLaTeX with named fonts is slow the first time, because it reads every font. `\mathbbm` is drawn with the doublestroke font.
