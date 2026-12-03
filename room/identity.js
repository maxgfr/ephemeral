// Presenter identity, on pqbox (vendor/pqbox-*.js, suite pqbox-max). The
// presenter's browser holds a composite signing key pair, ML-DSA-87 + ECDSA
// P-384: a signature verifies only if both halves do, so forging one means
// breaking both. The room ID is the first 32 hex chars (128 bits) of
// SHA3-256(public key). The audience checks that the announced key hashes to
// the room ID in the URL, then checks every signature. Nobody without the
// private key can speak for the room.
//
// The key pair lives in IndexedDB (room/db.js) as pqbox bytes. Unlike a
// WebCrypto CryptoKey it cannot be marked non-extractable, so any script on
// the maxgfr.github.io origin could read it there (see README, Privacy).
import { signKeygen, sign as pqSign, verify as pqVerify, sha3_256 } from '../vendor/pqbox-1.0.0.js'
import { hex, fromHex } from '../core/ids.js'
import { idbStore } from './db.js'

export const SUITE = 'pqbox-max'
export const ROOM_ID_LENGTH = 32 // hex chars
// pqbox-max sizes, PQB header included: anything longer is not ours.
export const PUB_HEX_LENGTH = 2 * 2695
export const SIG_HEX_LENGTH = 2 * 4729

const enc = new TextEncoder()
const keyName = roomId => `ephemeral-host-${roomId}`

export const roomIdOf = pubRaw => hex(sha3_256(pubRaw)).slice(0, ROOM_ID_LENGTH)

// Rejects when the key cannot be stored: without it a reload loses the room.
export async function createHost(keys = idbStore('keys')) {
  const { publicKey, secretKey } = signKeygen(SUITE)
  const roomId = roomIdOf(publicKey)
  await keys.set(keyName(roomId), { secretKey, pub: hex(publicKey) })
  return roomId
}

export async function loadHost(roomId, keys = idbStore('keys')) {
  const saved = await keys.get(keyName(roomId)).catch(() => undefined)
  if (!(saved?.secretKey instanceof Uint8Array) || typeof saved.pub !== 'string') return null
  const { secretKey } = saved

  // Sign the JSON string itself and ship it as-is: no key-order ambiguity
  // when the other side verifies.
  async function sign(obj) {
    const payload = JSON.stringify(obj)
    return { payload, sig: hex(pqSign(secretKey, enc.encode(payload))) }
  }

  return {
    pub: saved.pub,
    sign,
    // Bound to our peerId so a peer relaying it from another connection fails.
    async hello(peerId) {
      return { pub: saved.pub, ...(await sign({ peerId, t: Date.now() })) }
    },
  }
}

export async function makeVerifier(roomId, pubHex) {
  let pubRaw
  try {
    if (typeof pubHex !== 'string' || pubHex.length !== PUB_HEX_LENGTH) return null
    pubRaw = fromHex(pubHex)
    if (roomIdOf(pubRaw) !== roomId) return null // not this room's host
  } catch {
    return null
  }
  // pqbox reads pqbox-max objects only: a key or signature of another suite,
  // or a malformed one, throws and counts as a failure.
  return async ({ payload, sig } = {}) => {
    try {
      if (typeof payload !== 'string' || typeof sig !== 'string' || sig.length !== SIG_HEX_LENGTH) return null
      return pqVerify(pubRaw, enc.encode(payload), fromHex(sig)) ? JSON.parse(payload) : null
    } catch {
      return null
    }
  }
}

// Returns a verifier for this room's states when `msg` is a valid hello from
// `senderPeerId`, otherwise null. The cheap checks (key hashes to the room,
// payload names the sender) run before the signature is verified.
export async function verifyHello(roomId, msg, senderPeerId) {
  if (!msg || typeof msg.pub !== 'string' || typeof msg.payload !== 'string') return null
  let claimed
  try {
    claimed = JSON.parse(msg.payload)?.peerId
  } catch {
    return null
  }
  if (claimed !== senderPeerId) return null
  const verify = await makeVerifier(roomId, msg.pub)
  if (!verify) return null
  const body = await verify(msg)
  return body?.peerId === senderPeerId ? verify : null
}
