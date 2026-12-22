import { hex } from '../core/ids.js'

// What the presenter's signature is tied to: the DTLS certificates of the
// WebRTC connection it is sent over. Each browser refuses a connection whose
// certificate is not the one announced in the SDP, so whoever relays the
// presenter's words from another connection shows another fingerprint.

// The one certificate fingerprint an SDP announces, or null. An SDP may list
// several, and the browser accepts any of them: a peer could then show its own
// next to someone else's, so more than one is refused.
export function fingerprintOf(sdp) {
  if (typeof sdp !== 'string') return null
  const found = new Set()
  for (const [, algo, value] of sdp.matchAll(/^a=fingerprint:(\S+) +(\S+)[ \t]*\r?$/gim)) {
    found.add(`${algo.toLowerCase()} ${value.toUpperCase()}`)
  }
  // A line the pattern does not read may still mean something to the browser.
  const read = sdp.match(/^a=fingerprint:(\S+) +(\S+)[ \t]*\r?$/gim)?.length ?? 0
  if (read !== (sdp.match(/a=fingerprint/gi)?.length ?? 0)) return null
  const [only] = found
  return found.size === 1 && /^sha-(256|384|512) [0-9A-F]{2}(:[0-9A-F]{2}){31,63}$/.test(only) ? only : null
}

// Both ends of a connection as this browser sees them, or null. A connection
// keeps the certificates it was first seen with: a peer can send a new SDP over
// an open connection, naming someone else, before anything notices. So look at
// it as soon as it opens.
const first = new WeakMap()
export function channelOf(pc) {
  const mine = fingerprintOf(pc?.localDescription?.sdp)
  const theirs = fingerprintOf(pc?.remoteDescription?.sdp)
  if (!mine || !theirs) return null
  const now = { mine, theirs }
  if (!first.has(pc)) first.set(pc, now)
  const was = first.get(pc)
  return was.mine === mine && was.theirs === theirs ? now : null
}

// The same, against the certificate the peer really showed where the browser
// tells (all but Firefox): the SDP is only what they announced.
export async function provenChannel(pc) {
  const channel = channelOf(pc)
  const shown = pc?.sctp?.transport?.getRemoteCertificates?.()
  if (!channel || !shown) return channel
  if (!shown.length) return null
  const [algo, value] = channel.theirs.split(' ')
  const digest = new Uint8Array(await crypto.subtle.digest(algo, shown[0]))
  return hex(digest).toUpperCase() === value.replaceAll(':', '') ? channelOf(pc) : null
}
