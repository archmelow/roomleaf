# Roomleaf

A LaTeX editor for a paper and its co-authors, without accounts: enter a room code and write together.
It runs entirely in the browser: https://archmelow.github.io/roomleaf/

Roomleaf is a modified version of [Overleaf Community Edition](https://github.com/overleaf/overleaf)
(commit `e039ad26c5bf5422eb57b89fc7e57c75055e631d`), changed in December 2026, and is licensed under the
AGPL-3.0 like it (see `LICENSE`). It is not affiliated with or endorsed by Overleaf.

- `site/` – what replaces Overleaf's server, and how to build and deploy (`site/README.md`)
- `vendor/overleaf/` – the changes to Overleaf: apply `overleaf.patch` to that commit and add the webpack configuration
- `vendor/busytex/` – the changes to [texlyre-busytex](https://github.com/TeXlyre/texlyre-busytex) (TeX Live 2026 in WebAssembly)
- `texpack/` – scripts that cut TeX Live into small downloads
- the `gh-pages` branch holds the built site

The TeX Live packages keep their own licences.
