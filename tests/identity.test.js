import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signKeygen, sign } from '../vendor/pqbox-1.0.0.js'
import { hex } from '../core/ids.js'
import { createHost, loadHost, makeVerifier, verifyHello, roomIdOf } from '../room/identity.js'
import { fullStore, memoryStore } from './helpers.js'

const enc = new TextEncoder()
// "PQB", format version 2, object type, suite 0x02 (pqbox-max)
const PUB_HEADER = '5051420211' + '02'
const SIG_HEADER = '5051420213' + '02'

async function newHost() {
  const keys = memoryStore()
  const roomId = await createHost(keys)
  return { keys, roomId, host: await loadHost(roomId, keys) }
}

test('createHost derives a 32-hex roomId and loadHost restores the key', async () => {
  const { keys, roomId, host } = await newHost()
  assert.match(roomId, /^[0-9a-f]{32}$/)
  assert.ok(host)
  assert.ok(host.pub.startsWith(PUB_HEADER), 'a pqbox-max signing public key')
  assert.equal(host.pub.length, 2 * 2695)
  assert.equal(await loadHost('0'.repeat(32), keys), null)
})

test('the room ID is SHA3-256 of the public key, truncated to 128 bits', async () => {
  const { roomId, host } = await newHost()
  const pub = Buffer.from(host.pub, 'hex')
  assert.equal(roomIdOf(pub), roomId)
  assert.equal(roomIdOf(new Uint8Array(0)), 'a7ffc6f8bf1ed76651c14756a061d662')
})

test('the stored key pair is pqbox bytes, nothing else', async () => {
  const { keys, roomId, host } = await newHost()
  const saved = keys.map.get(`ephemeral-host-${roomId}`)
  assert.deepEqual(Object.keys(saved).sort(), ['pub', 'secretKey'])
  assert.ok(saved.secretKey instanceof Uint8Array)
  assert.equal(saved.pub, host.pub)
})

test('a key stored in another shape is not loaded', async () => {
  const keys = memoryStore()
  keys.map.set('ephemeral-host-' + 'a'.repeat(32), { privateKey: {}, pub: 'ab' })
  assert.equal(await loadHost('a'.repeat(32), keys), null)
})

test('a signed payload round-trips through the verifier', async () => {
  const { roomId, host } = await newHost()
  const verify = await makeVerifier(roomId, host.pub)
  const signed = await host.sign({ seq: 3, poll: null })
  assert.ok(signed.sig.startsWith(SIG_HEADER), 'a pqbox-max composite signature')
  assert.equal(signed.sig.length, 2 * 4729)
  assert.deepEqual(await verify(signed), { seq: 3, poll: null })
})

test('makeVerifier refuses a key that does not hash to the roomId', async () => {
  const a = await newHost()
  const b = await newHost()
  assert.equal(await makeVerifier(a.roomId, b.host.pub), null)
  assert.equal(await makeVerifier(a.roomId, 'not hex'), null)
  assert.equal(await makeVerifier(a.roomId, a.host.pub.slice(0, -2)), null)
  assert.equal(await makeVerifier(a.roomId, 42), null)
})

test('a tampered payload or signature fails verification', async () => {
  const { roomId, host } = await newHost()
  const verify = await makeVerifier(roomId, host.pub)
  const signed = await host.sign({ seq: 1, tally: [1, 2] })
  assert.equal(await verify({ ...signed, payload: signed.payload.replace('[1,2]', '[9,2]') }), null)
  // A flip in the ML-DSA-87 half, then in the ECDSA P-384 half (at the end):
  // either alone is enough to fail.
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'a' ? 'b' : 'a') + s.slice(i + 1)
  assert.equal(await verify({ ...signed, sig: flip(signed.sig, 40) }), null)
  assert.equal(await verify({ ...signed, sig: flip(signed.sig, signed.sig.length - 3) }), null)
  assert.equal(await verify({ ...signed, sig: signed.sig.slice(0, -2) }), null)
  assert.equal(await verify({ payload: signed.payload, sig: 'zz' }), null)
  assert.equal(await verify({ payload: signed.payload }), null)
  assert.equal(await verify(), null)
})

test('a state signed by another room key is rejected', async () => {
  const { roomId, host } = await newHost()
  const other = await newHost()
  const verify = await makeVerifier(roomId, host.pub)
  assert.equal(await verify(await other.host.sign({ seq: 99 })), null)
})

test('a key of another suite is refused, even when it hashes to the room ID', async () => {
  const payload = JSON.stringify({ seq: 1 })
  const xwing = signKeygen('xwing')
  const roomId = roomIdOf(xwing.publicKey)
  const sig = hex(sign(xwing.secretKey, enc.encode(payload), { allowSuites: ['xwing'] }))
  // Not a pqbox-max key: refused on size before any parsing.
  assert.equal(await makeVerifier(roomId, hex(xwing.publicKey)), null)
  assert.equal(await verifyHello(roomId, { pub: hex(xwing.publicKey), payload, sig }, 'p1'), null)
})

test('a classical ECDSA P-256 key is refused, even when it hashes to the room ID', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
  const roomId = roomIdOf(pubRaw)
  const payload = JSON.stringify({ peerId: 'p1', t: Date.now() })
  const sig = hex(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, enc.encode(payload)))
  assert.equal(await makeVerifier(roomId, hex(pubRaw)), null)
  assert.equal(await verifyHello(roomId, { pub: hex(pubRaw), payload, sig }, 'p1'), null)
})

test('hello is bound to the sender peerId', async () => {
  const { roomId, host } = await newHost()
  const hello = await host.hello('peer-host')
  assert.ok(await verifyHello(roomId, hello, 'peer-host'))
  // Someone relaying the host's hello from their own connection
  assert.equal(await verifyHello(roomId, hello, 'peer-mallory'), null)
  // ... or rewriting the peerId in it
  const rewritten = { ...hello, payload: hello.payload.replace('peer-host', 'peer-mallory') }
  assert.equal(await verifyHello(roomId, rewritten, 'peer-mallory'), null)
  // Wrong room
  assert.equal(await verifyHello('f'.repeat(32), hello, 'peer-host'), null)
  // Garbage
  assert.equal(await verifyHello(roomId, { pub: 1 }, 'peer-host'), null)
  assert.equal(await verifyHello(roomId, { ...hello, payload: '{' }, 'peer-host'), null)
  assert.equal(await verifyHello(roomId, null, 'peer-host'), null)
})

test('verifyHello returns a verifier usable for later states', async () => {
  const { roomId, host } = await newHost()
  const verify = await verifyHello(roomId, await host.hello('p1'), 'p1')
  assert.deepEqual(await verify(await host.sign({ seq: 7 })), { seq: 7 })
})

test('createHost rejects when the key cannot be stored', async () => {
  await assert.rejects(createHost(fullStore()))
})
