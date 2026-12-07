#!/usr/bin/env bash
# Builds bondhu-deploy.zip for cPanel shared hosting: CSS and vendor files
# built here, production-only node_modules included, so the server never runs
# npm install. shop.db is deliberately left out — never overwrite the live one.
set -euo pipefail
cd "$(dirname "$0")/.."

npm run build

STAGE=.deploy
ZIP=bondhu-deploy.zip
rm -rf "$STAGE" "$ZIP"
mkdir "$STAGE"
cp -r server.js package.json package-lock.json public "$STAGE"/

# Fallback startup file for hosts whose Passenger cannot load an ES module
# directly: set "Application startup file" to app.cjs instead of server.js.
printf "import('./server.js');\n" > "$STAGE/app.cjs"

(cd "$STAGE" && npm ci --omit=dev --no-audit --no-fund)
(cd "$STAGE" && zip -qr "../$ZIP" .)
rm -rf "$STAGE"

echo "Created $ZIP ($(du -h "$ZIP" | cut -f1))"
