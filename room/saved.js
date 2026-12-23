// The presenter's polls and questions, kept per room in IndexedDB so a reload
// gives them back. Earlier versions kept them in localStorage under the same
// key: that copy is moved over once, then removed (it is this app's own).
import { idbStore } from './db.js'
import { holdRoom } from './lock.js'
import { hostKeyName, stateKey } from './protocol.js'

// Rejects with a RoomUnreadable when the browser does not say what it holds:
// starting empty would then write over the polls and questions of the room.
export async function loadRoom(roomId, rooms = idbStore('rooms'), legacy = globalThis.localStorage) {
  const read = () => rooms.get(stateKey(roomId))
  const saved = await read().catch(read).catch(cause => {
    throw Object.assign(new Error('the saved room could not be read', { cause }), { name: 'RoomUnreadable' })
  })
  if (saved && typeof saved === 'object') return saved
  let old
  try {
    old = JSON.parse(legacy?.getItem(stateKey(roomId)) ?? 'null')
  } catch {
    return {}
  }
  if (!old || typeof old !== 'object') return {}
  if (await saveRoom(roomId, old, rooms)) {
    try {
      legacy.removeItem(stateKey(roomId))
    } catch {}
  }
  return old
}

// true once the state is on disk; false when the browser refused it.
export async function saveRoom(roomId, state, rooms = idbStore('rooms')) {
  try {
    await rooms.set(stateKey(roomId), state)
    return true
  } catch {
    return false
  }
}

// The rooms this browser presented and that hold something, latest first: the
// link of a closed tab is the only other way back to them. Empty when unreadable.
export async function recentRooms(rooms = idbStore('rooms'), max = 5) {
  const list = v => (Array.isArray(v) ? v : [])
  const all = await rooms.entries().catch(() => [])
  return all.flatMap(([key, saved]) => {
    const roomId = String(key).slice(stateKey('').length)
    if (!/^[0-9a-f]{32}$/.test(roomId) || !saved || typeof saved !== 'object') return []
    const polls = [...list(saved.history), ...(saved.poll ? [saved.poll] : [])]
    const questions = list(saved.questions)
    if (!polls.length && !questions.length) return []
    const at = Number(saved.savedAt) || Math.max(0, ...questions.map(q => Number(q?.at) || 0))
    return [{ roomId, title: String(polls[0]?.question ?? questions[0]?.text ?? ''), polls: polls.length, questions: questions.length, at }]
  }).sort((a, b) => b.at - a.at).slice(0, max)
}

// Erases a room and its key. True once both are off the disk.
export async function forgetRoom(roomId, rooms = idbStore('rooms'), keys = idbStore('keys')) {
  try {
    await rooms.delete(stateKey(roomId))
    await keys.delete(hostKeyName(roomId))
    return true
  } catch {
    return false
  }
}

// Erases a room unless a tab presents it, which would save it again. Lets go
// of it whatever happens: a second try must not find the first one's lock.
export async function deleteRoom(roomId, { locks, rooms, keys } = {}) {
  const lock = await holdRoom(roomId, { locks, wait: 300 })
  if (!lock) return 'open'
  const gone = await forgetRoom(roomId, rooms, keys)
  lock.release()
  return gone ? 'deleted' : 'refused'
}
