// Public Nostr relays tested with real Trystero peer discovery. Keep the two
// responsive relays from the previous app-ID-derived selection so older clients
// can still find newer clients. The other three replace unavailable endpoints.
export const DEFAULT_RELAYS = Object.freeze([
  'wss://schnorr.me',
  'wss://strfry.shock.network',
  'wss://nos.lol',
  'wss://purplerelay.com',
  'wss://relay.sigit.io',
])

export function relayConfig() {
  return { urls: [...DEFAULT_RELAYS], redundancy: DEFAULT_RELAYS.length }
}
