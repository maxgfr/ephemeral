import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signKeygen, sign } from '../vendor/pqbox.js'
import { hex } from '../core/ids.js'
import { createHost, isOldHello, loadHost, makeVerifier, verifyHello, roomIdOf } from '../room/identity.js'
import { channelOf } from '../room/channel.js'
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
  const { hello, expected } = await greeted()
  // Not a pqbox-max key: refused on size before any parsing.
  assert.equal(await makeVerifier(roomId, hex(xwing.publicKey)), null)
  assert.equal(await verifyHello(roomId, { pub: hex(xwing.publicKey), payload: hello.payload, sig }, expected), null)
})

test('a classical ECDSA P-256 key is refused, even when it hashes to the room ID', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
  const roomId = roomIdOf(pubRaw)
  const { hello, expected } = await greeted()
  const { payload } = hello
  const sig = hex(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, enc.encode(payload)))
  assert.equal(await makeVerifier(roomId, hex(pubRaw)), null)
  assert.equal(await verifyHello(roomId, { pub: hex(pubRaw), payload, sig }, expected), null)
})

/** A WebRTC connection between two certificates, as each end sees it. */
const cert = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex').toUpperCase().match(/../g).join(':')
const sdp = fp => ({ sdp: `v=0\r\na=group:BUNDLE 0\r\na=fingerprint:sha-256 ${fp}\r\na=setup:active\r\n` })
function connect(a = cert(), b = cert()) {
  const end = (mine, theirs) => channelOf({ localDescription: sdp(mine), remoteDescription: sdp(theirs) })
  return [end(a, b), end(b, a)]
}
const nonce = () => hex(crypto.getRandomValues(new Uint8Array(16)))

/** The presenter answers a phone's nonce over the connection between them. */
async function greeted() {
  const { roomId, host } = await newHost()
  const [atHost, atPhone] = connect()
  const n = nonce()
  const hello = await host.hello({ peerId: 'host', nonce: n, session: 's1', channel: atHost })
  return { roomId, host, hello, expected: { peerId: 'host', nonce: n, channel: atPhone } }
}

test('a hello answers one nonce, over one connection', async () => {
  const { roomId, host, hello, expected } = await greeted()
  const ok = await verifyHello(roomId, hello, expected)
  assert.equal(ok.session, 's1')
  assert.deepEqual(await ok.verify(await host.sign({ seq: 7 })), { seq: 7 })
  // Later, or to someone else: another nonce.
  assert.equal(await verifyHello(roomId, hello, { ...expected, nonce: nonce() }), null)
  assert.equal(await verifyHello(roomId, hello, { ...expected, nonce: undefined }), null)
  // The same peer ID over another connection: whoever took it has another certificate.
  assert.equal(await verifyHello(roomId, hello, { ...expected, channel: connect()[1] }), null)
  assert.equal(await verifyHello(roomId, hello, { ...expected, channel: null }), null)
  assert.equal(await verifyHello(roomId, hello, { ...expected, peerId: 'mallory' }), null)
  assert.equal(await verifyHello('f'.repeat(32), hello, expected), null)
  assert.equal(await verifyHello(roomId, hello), null)
  for (const bad of [null, { pub: 1 }, { ...hello, payload: '{' }, { ...hello, payload: 'null' }])
    assert.equal(await verifyHello(roomId, bad, expected), null)
})

test('someone between the phone and the presenter cannot pass the hello on', async () => {
  const { roomId, host } = await newHost()
  const [atHost, atMalloryUp] = connect()
  const [atMalloryDown, atPhone] = connect()
  // The phone's nonce goes to Mallory, under the presenter's peer ID; Mallory asks the presenter.
  const n = nonce()
  const relayed = await host.hello({ peerId: 'host', nonce: n, session: 's1', channel: atHost })
  assert.ok(await verifyHello(roomId, relayed, { peerId: 'host', nonce: n, channel: atMalloryUp }))
  const expected = { peerId: 'host', nonce: n, channel: atPhone }
  assert.equal(await verifyHello(roomId, relayed, expected), null)
  // Rewritten to fit, the signature no longer does; signed with another key, the room does not.
  const body = { ...JSON.parse(relayed.payload), host: atMalloryDown.mine, guest: atMalloryDown.theirs }
  assert.equal(await verifyHello(roomId, { ...relayed, payload: JSON.stringify(body) }, expected), null)
  const mallory = await newHost()
  const own = await mallory.host.hello({ peerId: 'host', nonce: n, session: 's1', channel: atMalloryDown })
  assert.equal(await verifyHello(roomId, own, expected), null)
  assert.equal(await verifyHello(roomId, { ...own, pub: host.pub }, expected), null)
})

test('a presenter page from before the nonce is not trusted, only told apart', async () => {
  const { roomId, host, hello, expected } = await greeted()
  const old = { pub: host.pub, ...(await host.sign({ peerId: 'host', t: Date.now() })) }
  assert.equal(await verifyHello(roomId, old, expected), null)
  assert.equal(await isOldHello(roomId, old), true)
  assert.equal(await isOldHello(roomId, hello), false)
  assert.equal(await isOldHello('f'.repeat(32), old), false)
  assert.equal(await isOldHello(roomId, { ...old, sig: hello.sig }), false)
  assert.equal(await isOldHello(roomId, null), false)
})

test('createHost rejects when the key cannot be stored', async () => {
  await assert.rejects(createHost(fullStore()))
})

test('a passing read failure does not turn the presenter into a phone', async () => {
  const { keys, roomId } = await newHost()
  let failures = 1
  const flaky = { get: async k => {
    if (failures-- > 0) throw new Error('not now')
    return keys.get(k)
  } }
  assert.ok(await loadHost(roomId, flaky))
  failures = 2
  assert.equal(await loadHost(roomId, flaky), null)
})
