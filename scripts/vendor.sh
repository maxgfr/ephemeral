#!/usr/bin/env bash
# Rebuild vendor/*.js from the versions locked in package-lock.json. The site
# never runs npm; this script is only for maintainers bumping a dependency.
# Output is committed, and CI checks that it matches the lockfile. File names
# carry no version (the banner and LICENSES.md do), so imports never change.
# Everything is built aside first: a failure leaves vendor/ as it was, and files
# this script does not make are never touched.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
mkdir "$tmp/vendor"
trap 'rm -rf "$tmp"' EXIT

cd "$root"
npm ci --no-audit --no-fund >/dev/null

version() { node -p "require('./node_modules/$1/package.json').version"; }
TRYSTERO="$(version trystero)"
QRCODE="$(version qrcode-generator)"
PQBOX="$(version pqbox)"

echo "export { getRelaySockets, joinRoom, selfId } from 'trystero'" > "$tmp/trystero-entry.js"
echo "export { default } from 'qrcode-generator'" > "$tmp/qrcode-entry.js"
echo "export * from 'pqbox'" > "$tmp/pqbox-entry.js"

banner() {
  printf '/* %s, bundled by scripts/vendor.sh. MIT licensed; see vendor/LICENSES.md. */' "$1"
}

bundle() { # entry, banner, output
  NODE_PATH="$root/node_modules" npx esbuild "$tmp/$1" --bundle --format=esm --minify --legal-comments=none \
    --banner:js="$(banner "$2")" --outfile="$tmp/vendor/$3"
}

bundle trystero-entry.js "trystero@$TRYSTERO (with @trystero-p2p/core, @trystero-p2p/nostr, @noble/secp256k1)" trystero.js
bundle qrcode-entry.js "qrcode-generator@$QRCODE" qrcode-generator.js
# pqbox embeds its WebAssembly as base64 and instantiates it synchronously on
# import: the bundle is one plain ES module, with no .wasm file to fetch.
bundle pqbox-entry.js "pqbox@$PQBOX (WebAssembly embedded)" pqbox.js

{
  echo '# Third-party licenses'
  echo
  echo 'The files in this folder are bundled from these npm packages by `scripts/vendor.sh`.'
  for pkg in trystero @trystero-p2p/core @trystero-p2p/nostr @noble/secp256k1 qrcode-generator pqbox; do
    dir="node_modules/$pkg"
    echo
    echo "## $pkg@$(version "$pkg")"
    echo
    echo '```'
    if ls "$dir"/LICENSE* >/dev/null 2>&1; then cat "$dir"/LICENSE*; echo; else node -p "const p = require('./$dir/package.json'); 'License: ' + p.license + ' (no LICENSE file in the package)\nAuthor: ' + (p.author?.name ?? p.author) + '\nSource: ' + (p.repository?.url ?? p.homepage)"; fi
    echo '```'
  done
} > "$tmp/vendor/LICENSES.md"

mkdir -p "$root/vendor"
mv "$tmp"/vendor/* "$root/vendor/"

ls -l "$root/vendor"
