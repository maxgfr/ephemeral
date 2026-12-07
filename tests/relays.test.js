import assert from 'node:assert/strict'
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
