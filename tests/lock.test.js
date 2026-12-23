import { test } from 'node:test'
import assert from 'node:assert/strict'
import { holdRoom } from '../room/lock.js'

const ROOM = 'a'.repeat(32)
const abort = () => new DOMException('no', 'AbortError')

/** navigator.locks for several tabs, as far as holdRoom uses it. */
function lockManager() {
  const holders = new Map()
  const queue = []
  const take = tab => {
    holders.set(tab.name, tab)
    tab.run().then(tab.resolve, tab.reject)
  }
  return {
    request: (name, { steal, signal }, run) => new Promise((resolve, reject) => {
      const tab = { name, run, resolve, reject }
      if (steal) holders.get(name)?.reject(abort())
      if (steal || !holders.has(name)) return take(tab)
      queue.push(tab)
      signal.addEventListener('abort', () => {
        const i = queue.indexOf(tab)
        if (i < 0) return // granted already
        queue.splice(i, 1)
        reject(signal.reason)
      })
    }),
    close(name) {
      holders.delete(name)
      const i = queue.findIndex(tab => tab.name === name)
      if (i >= 0) take(queue.splice(i, 1)[0])
    },
  }
}
const settled = p => Promise.race([p.then(() => true), new Promise(r => setTimeout(r, 20, false))])

test('a second tab does not get a room that another one presents', async () => {
  const locks = lockManager()
  const first = await holdRoom(ROOM, { locks })
  assert.ok(first)
  assert.equal(await holdRoom(ROOM, { locks, wait: 10 }), null)
  assert.ok(await holdRoom('b'.repeat(32), { locks }))
  assert.equal(await settled(first.lost), false)
})

test('a second tab can take the room over, and the first one hears it', async () => {
  const locks = lockManager()
  const first = await holdRoom(ROOM, { locks })
  const second = await holdRoom(ROOM, { locks, steal: true })
  assert.equal(await settled(first.lost), true)
  assert.equal(await settled(second.lost), false)
})

test('a page that reloads waits for its former self to let go', async () => {
  const locks = lockManager()
  await holdRoom(ROOM, { locks })
  const again = holdRoom(ROOM, { locks, wait: 1000 })
  locks.close(`ephemeral-room-${ROOM}`)
  assert.ok(await again)
})

test('a browser without locks, or that refuses them, still presents', async () => {
  assert.ok(await holdRoom(ROOM, { locks: null }))
  const refusing = { request: async () => { throw new DOMException('no', 'SecurityError') } }
  assert.ok(await holdRoom(ROOM, { locks: refusing }))
})
