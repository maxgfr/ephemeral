import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { DEFAULT_RELAYS, relayConfig } from '../core/relays.js'

test('five distinct secure relays retain the working original rendezvous endpoints', () => {
  assert.equal(DEFAULT_RELAYS.length, 5)
  assert.equal(new Set(DEFAULT_RELAYS).size, 5)
  assert.ok(DEFAULT_RELAYS.every(url => new URL(url).protocol === 'wss:'))
  assert.ok(DEFAULT_RELAYS.includes('wss://schnorr.me'))
  assert.ok(DEFAULT_RELAYS.includes('wss://strfry.shock.network'))
  assert.equal(relayConfig().redundancy, DEFAULT_RELAYS.length)
  const config = relayConfig()
  config.urls.pop()
  assert.equal(DEFAULT_RELAYS.length, 5)
})

test('the README names every third party that the pages contact', async () => {
  const [readme, trystero] = await Promise.all(['README.md', 'vendor/trystero.js'].map(f => readFile(new URL(`../${f}`, import.meta.url), 'utf8')))
  for (const url of DEFAULT_RELAYS) assert.ok(readme.includes(`\`${new URL(url).host}\``), url)
  // The STUN defaults, as bundled: when a new version changes them, change the README too.
  const stun = trystero.match(/stun:(?:\$\{[^}]*\}|[\w.:])+/g).map(url => url.replace(/\$\{[^}]*\}/, '#'))
  assert.deepEqual(stun, ['stun:stun#.l.google.com:19302', 'stun:stun.cloudflare.com:3478'])
  for (const host of ['stun.l.google.com', 'stun1.l.google.com', 'stun2.l.google.com', 'stun.cloudflare.com']) assert.ok(readme.includes(`\`${host}\``), host)
})
