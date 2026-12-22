#!/bin/bash
# packs full.bin into the bundles the site serves (LEVEL=1 for a quick try)
cd "$(dirname "$0")" && UV_THREADPOOL_SIZE=16 node --max-old-space-size=6000 pack.cjs && cp ../site/node_modules/fflate/umd/index.js out/fflate.js
