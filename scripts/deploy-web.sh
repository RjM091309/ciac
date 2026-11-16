#!/usr/bin/env bash
# Rebuild the frontend served by `vite preview` (pm2 "ciac-dev") without
# taking the site down: build into dist-next/, then swap it in.
#
# - A plain `vite build` empties dist/ first, so the live site would serve
#   errors for the whole build (~1 min). Building elsewhere avoids that.
# - Hashed files from the previous build are carried over for 14 days, so a
#   tab opened before the deploy can still load its lazy-loaded pages
#   instead of hitting a missing chunk.
set -euo pipefail
cd "$(dirname "$0")/.."

npx vite build --outDir dist-next --emptyOutDir

if [ -d dist/assets ]; then
  cp -rp --update=none dist/assets/. dist-next/assets/
  # New files have a fresh mtime; only carried-over ones get old enough to prune.
  find dist-next/assets -type f -mtime +14 -delete
fi

rm -rf dist-prev
[ -d dist ] && mv dist dist-prev
mv dist-next dist

# No restart needed: vite preview serves dist/ straight from disk on every
# request (sirv dev mode), so the swapped-in files are live immediately.
echo "Frontend deployed (previous build kept in dist-prev/)."
