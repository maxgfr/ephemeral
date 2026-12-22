import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, test } from 'node:test'

const script = fileURLToPath(new URL('../scripts/vendor.sh', import.meta.url))
const PACKAGES = ['trystero', '@trystero-p2p/core', '@trystero-p2p/nostr', '@noble/secp256k1', 'qrcode-generator', 'pqbox']
let root

// A copy of the script in a project of its own, where npm does nothing.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vendor-'))
  for (const dir of ['bin', 'scripts', 'vendor', ...PACKAGES.map(p => `node_modules/${p}`)]) mkdirSync(join(root, dir), { recursive: true })
  for (const p of PACKAGES) writeFileSync(join(root, 'node_modules', p, 'package.json'), JSON.stringify({ version: '1.0.0', license: 'MIT', author: 'x', homepage: 'y' }))
  cpSync(script, join(root, 'scripts/vendor.sh'))
  writeFileSync(join(root, 'bin/npm'), '#!/bin/sh\n', { mode: 0o755 })
  for (const file of ['trystero.js', 'custom.js', 'LICENSES.md']) writeFileSync(join(root, 'vendor', file), 'before')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Runs it with a bundler that writes "bundled", and fails for one of the outputs. */
function run(failing = 'none') {
  writeFileSync(join(root, 'bin/npx'), `#!/bin/sh
for a in "$@"; do case "$a" in --outfile=*${failing}) exit 1 ;; --outfile=*) echo bundled > "\${a#--outfile=}" ;; esac; done
`, { mode: 0o755 })
  const { status } = spawnSync('bash', [join(root, 'scripts/vendor.sh')], { env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}` } })
  return status
}
const vendor = () => Object.fromEntries(readdirSync(join(root, 'vendor')).sort().map(f => [f, readFileSync(join(root, 'vendor', f), 'utf8').trim()]))

test('a failed build leaves vendor/ as it was', () => {
  const before = vendor()
  for (const file of ['trystero.js', 'pqbox.js']) {
    assert.notEqual(run(file), 0)
    assert.deepEqual(vendor(), before)
  }
})

test('a build replaces its own files only', () => {
  assert.equal(run(), 0)
  const { 'LICENSES.md': licenses, ...files } = vendor()
  assert.deepEqual(files, { 'custom.js': 'before', 'pqbox.js': 'bundled', 'qrcode-generator.js': 'bundled', 'trystero.js': 'bundled' })
  assert.match(licenses, /^# Third-party licenses/)
})
