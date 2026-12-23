// Presenter identity, on pqbox (vendor/pqbox.js, suite pqbox-max). The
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
import { signKeygen, sign as pqSign, verify as pqVerify, sha3_256 } from '../vendor/pqbox.js'
import { hex, fromHex } from '../core/ids.js'
import { idbStore } from './db.js'
import { hostKeyName as keyName } from './protocol.js'

export const SUITE = 'pqbox-max'
export const HELLO_VERSION = 2
export const ROOM_ID_LENGTH = 32 // hex chars
// pqbox-max sizes, PQB header included: anything longer is not ours.
export const PUB_HEX_LENGTH = 2 * 2695
export const SIG_HEX_LENGTH = 2 * 4729

const enc = new TextEncoder()

export const roomIdOf = pubRaw => hex(sha3_256(pubRaw)).slice(0, ROOM_ID_LENGTH)

// Rejects when the key cannot be stored: without it a reload loses the room.
export async function createHost(keys = idbStore('keys')) {
  const { publicKey, secretKey } = signKeygen(SUITE)
  const roomId = roomIdOf(publicKey)
  await keys.set(keyName(roomId), { secretKey, pub: hex(publicKey) })
  return roomId
}

export async function loadHost(roomId, keys = idbStore('keys')) {
  // Without it the presenter would be taken for a phone, so a read that fails is
  // tried again. After that, it is a phone whose browser blocks IndexedDB.
  const read = () => keys.get(keyName(roomId))
  const saved = await read().catch(read).catch(() => undefined)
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
    // The answer to one phone's challenge, over one connection: peer IDs are
    // only announced, so the signature names the certificates at both ends
    // (room/channel.js). Relayed or replayed, it does not match.
    async hello({ peerId, nonce, session, channel }) {
      const body = { v: HELLO_VERSION, peerId, nonce, session, host: channel.mine, guest: channel.theirs }
      return { pub: saved.pub, ...(await sign(body)) }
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

// `expected` is what this side knows by itself: the sender's peerId, the nonce
// it sent them, and the connection's certificates. Returns the verifier of this
// room's states and the presenter's session when `msg` answers it, otherwise
// null. The cheap checks run before the signature is verified.
export async function verifyHello(roomId, msg, { peerId, nonce, channel } = {}) {
  if (!msg || typeof msg.pub !== 'string' || typeof msg.payload !== 'string') return null
  if (!peerId || !nonce || !channel) return null
  const answers = body =>
    body?.v === HELLO_VERSION && body.peerId === peerId && body.nonce === nonce &&
    body.host === channel.theirs && body.guest === channel.mine && typeof body.session === 'string'
  try {
    if (!answers(JSON.parse(msg.payload))) return null
  } catch {
    return null
  }
  const verify = await makeVerifier(roomId, msg.pub)
  if (!verify) return null
  const body = await verify(msg)
  return answers(body) ? { session: body.session, verify } : null
}

// A presenter page from before the challenge: signed for this room, but bound
// to nothing. Never trusted, only told apart so the phone can say what is wrong.
export async function isOldHello(roomId, msg) {
  if (!msg || typeof msg.payload !== 'string') return false
  const verify = await makeVerifier(roomId, msg.pub)
  const body = await verify?.(msg)
  return typeof body?.peerId === 'string' && body.v === undefined && typeof body.t === 'number'
}
