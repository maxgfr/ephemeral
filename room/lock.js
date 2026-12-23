// One presenter tab per room and browser. Two tabs would each save their own
// copy of the polls and questions over the other's, and both answer the phones.

const never = new Promise(() => {})

// Resolves to { lost } once this tab holds the room; `lost` resolves when
// another tab takes it over. Null when another tab holds it: `wait` leaves a
// reloading page the time to let go. A browser without Web Locks is let in, as
// before them: the presenter then hears about the other tab (room/host.js).
export async function holdRoom(roomId, { steal = false, wait = 1500, locks = globalThis.navigator?.locks } = {}) {
  if (!locks) return { lost: never }
  const patience = new AbortController()
  const options = steal ? { steal: true } : { signal: patience.signal }
  if (!steal) setTimeout(() => patience.abort(), wait)
  let grant
  const granted = new Promise(resolve => (grant = resolve))
  const ended = locks.request(`ephemeral-room-${roomId}`, options, () => {
    grant(true)
    return never
  }).then(() => {}, err => err)
  const won = await Promise.race([granted, ended])
  if (won === true) return { lost: ended }
  return won?.name === 'AbortError' ? null : { lost: never }
}
