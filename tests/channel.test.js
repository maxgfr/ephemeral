import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { hex } from '../core/ids.js'
import { channelOf, fingerprintOf, provenChannel } from '../room/channel.js'

const A = Array(32).fill('AB').join(':')
const B = Array(32).fill('CD').join(':')
const sdp = (...lines) => ['v=0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ...lines, 'a=setup:active', ''].join('\r\n')

test('reads the one fingerprint an SDP announces', () => {
  const one = `a=fingerprint:sha-256 ${A}`
  assert.equal(fingerprintOf(sdp(one)), `sha-256 ${A}`)
  // Said twice (session and media level), or in another case: still one.
  assert.equal(fingerprintOf(sdp(one, `a=fingerprint:SHA-256 ${A.toLowerCase()}`)), `sha-256 ${A}`)
})

test('refuses what could pass for two certificates, or for none', () => {
  const one = `a=fingerprint:sha-256 ${A}`
  for (const bad of [
    sdp(),
    sdp(one, `a=fingerprint:sha-256 ${B}`),
    sdp(one, `a=fingerprint:sha-1 ${A}`),
    sdp(one, `a=fingerprint: sha-256 ${B}`),
    sdp(one, `a=fingerprint:sha-256 ${B} extra`),
    sdp(`a=fingerprint:md5 ${A}`),
    sdp('a=fingerprint:sha-256 AB:CD'),
    undefined,
    42,
  ])
    assert.equal(fingerprintOf(bad), null)
})

const d = fp => ({ sdp: sdp(`a=fingerprint:sha-256 ${fp}`) })

test('a connection is known by both its ends, once both are', () => {
  assert.deepEqual(channelOf({ localDescription: d(A), remoteDescription: d(B) }), { mine: `sha-256 ${A}`, theirs: `sha-256 ${B}` })
  assert.equal(channelOf({ localDescription: d(A), remoteDescription: null }), null)
  assert.equal(channelOf(undefined), null)
})

test('a connection cannot change its certificates on the way', () => {
  const pc = { localDescription: d(A), remoteDescription: d(B) }
  assert.ok(channelOf(pc))
  pc.remoteDescription = d(A)
  assert.equal(channelOf(pc), null)
  pc.remoteDescription = d(B)
  assert.ok(channelOf(pc))
})

test('where the browser tells which certificate was shown, the SDP must match it', async () => {
  const cert = new Uint8Array([1, 2, 3])
  const fp = hex(await webcrypto.subtle.digest('SHA-256', cert)).toUpperCase().match(/../g).join(':')
  const pc = (announced, shown) => ({
    localDescription: d(A),
    remoteDescription: d(announced),
    sctp: { transport: { getRemoteCertificates: () => shown } },
  })
  assert.equal((await provenChannel(pc(fp, [cert.buffer])))?.theirs, `sha-256 ${fp}`)
  assert.equal(await provenChannel(pc(B, [cert.buffer])), null)
  assert.equal(await provenChannel(pc(fp, [])), null)
  // Firefox does not tell: the SDP alone, as pinned when the connection opened.
  assert.ok(await provenChannel({ localDescription: d(A), remoteDescription: d(B), sctp: { transport: {} } }))
})
