#!/bin/bash
# bundles src/cli.js into the single file tools/roomleaf.mjs
cd "$(dirname "$0")" && npx esbuild src/cli.js --bundle --platform=node --format=esm --outfile=tools/roomleaf.mjs --log-level=error --banner:js="import{createRequire as makeRequire}from'node:module';const require=makeRequire(import.meta.url);"
