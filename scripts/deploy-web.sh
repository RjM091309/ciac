#!/usr/bin/env bash
# Rebuild the frontend that nginx serves straight from dist/ without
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

# Swap in the new build; the old one is removed (only dist/ is kept).
[ -d dist ] && mv dist dist-old
mv dist-next dist
rm -rf dist-old

# No restart needed: nginx reads dist/ from disk on every
# request, so the swapped-in files are live immediately.
echo "Frontend deployed."
