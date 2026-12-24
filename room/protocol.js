// Room protocol constants, shared by the presenter and the audience.
//
//   ask-id  everyone -> new peer         a fresh nonce, 32 hex chars
//   hello   host -> who asked (targeted) { pub, payload: {v: 2, peerId, nonce, session, host, guest}, sig }
//   state   host -> all / new peer       { payload: {session, seq, poll, tally, questions, more}, sig }
//   react   everyone -> everyone         "👏" (must be in REACTIONS)
//   vote    audience -> host (targeted)  { pollId, option }
//   counted host -> voter (targeted)     { pollId, option }, once the vote is in the tally
//   ask     audience -> host (targeted)  { id, text <= 200 }
//   upvote  audience -> host (targeted)  { questionId }
//   upvoted host -> upvoter (targeted)   { questionId }, once the upvote is in the count
import { DEFAULT_REACTIONS } from '../core/emoji.js'

export const roomName = roomId => `room-${roomId}`
export const REACTIONS = DEFAULT_REACTIONS
export const BROADCAST_MS = 300
export const HELLO_TIMEOUT_MS = 15_000
export const CHALLENGE_MS = 5_000
// Relays drop and come back: only say so when none has answered for that long.
export const RELAY_GRACE_MS = 10_000
export const isNonce = v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
// [rate per second, burst], applied on send and, per peer, on receive (the
// presenter allows twice the burst, see room/host.js).
export const LIMITS = { react: [4, 8], vote: [1, 3], ask: [1, 3], upvote: [1, 3] }

export const stateKey = roomId => `ephemeral-state-${roomId}`
export const hostKeyName = roomId => `ephemeral-host-${roomId}`

// The room ID in a link's hash, or null. Chat and mail apps glue punctuation
// or invisible characters to a link, or change its case: the ID is still there.
export function roomIdIn(hash) {
  let text = hash
  try {
    text = decodeURIComponent(hash)
  } catch {}
  return /^\W*([0-9a-f]{32})(?![0-9a-z])/i.exec(text)?.[1].toLowerCase() ?? null
}

// The query string stays out: it is about how the presenter came here.
export const joinUrl = ({ origin, pathname, hash } = location) => origin + pathname + hash
