// Thin wrapper over Trystero: tracked presence, several listeners per event,
// cached actions. Trystero 0.25 only allows one handler per event property,
// so everything here fans out to Sets.
import * as trystero from '../vendor/trystero.js'
import { relayConfig } from './relays.js'

const { joinRoom, selfId } = trystero
export { selfId }

// One appId for everything, rooms namespaced by prefix ("room-…", "widget-…").
// Trystero 0.25 shares one relay pool per page, so a page joining two
// different appIds only meets peers of the first. Keep the wire appId.
// The -v1 keeps future protocol versions apart.
export const APP_ID = 'ephemeral-v1'

// `options` passes straight to Trystero (relayConfig, turnConfig, password...).
export function openRoom(roomId, options = {}) {
  const appId = APP_ID
  const peers = new Set()
  const joinFns = new Set()
  const leaveFns = new Set()
  const errorFns = new Set()
  const actions = new Map()

  const room = joinRoom({ appId, relayConfig: relayConfig(), ...options }, roomId, {
    onJoinError: details => {
      console.warn('[ephemeral] join error', details)
      errorFns.forEach(f => f(details))
    },
  })

  room.onPeerJoin = id => {
    peers.add(id)
    joinFns.forEach(f => f(id))
  }
  room.onPeerLeave = id => {
    peers.delete(id)
    leaveFns.forEach(f => f(id))
  }

  const listen = set => f => {
    set.add(f)
    return () => set.delete(f)
  }

  return {
    selfId,
    // Everyone sorts the same set of IDs, so when a room is over `cap` every
    // browser agrees on exactly who is extra, without any coordination.
    isExtra: cap => [selfId, ...peers].sort().indexOf(selfId) >= cap,
    peers, // connected peer IDs, excluding self
    // The RTCPeerConnection to a peer, for what is tied to it (room/channel.js).
    connection: id => room.getPeers()[id],
    onJoin: listen(joinFns),
    onLeave: listen(leaveFns),
    onError: listen(errorFns),

    action(name) {
      if (actions.has(name)) return actions.get(name)
      const a = room.makeAction(name)
      const handlers = new Set()
      a.onMessage = (data, { peerId }) => handlers.forEach(h => h(data, peerId))
      const wrapped = {
        // A peer can vanish mid-send: that never throws, but says false. True
        // only means that it left: Trystero does not tell whether it arrived.
        send: (data, target) => a.send(data, target ? { target } : undefined).then(() => true, () => false),
        on: listen(handlers),
      }
      actions.set(name, wrapped)
      return wrapped
    },

    // Whether a signaling relay is reachable: without one, no peer can be found.
    // Null when nothing tells (the browser may hold an older vendor/trystero.js).
    relaysUp() {
      const sockets = Object.values(trystero.getRelaySockets?.() ?? {})
      return sockets.length ? sockets.some(s => s.readyState === 1) : null
    },

    leave() {
      peers.clear()
      return room.leave()
    },
  }
}
