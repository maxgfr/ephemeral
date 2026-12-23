import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forgetRoom, loadRoom, recentRooms, saveRoom } from '../room/saved.js'
import { fullStore, memoryStorage, memoryStore } from './helpers.js'

const ROOM = 'a'.repeat(20)
const KEY = `ephemeral-state-${ROOM}`

test('a saved room comes back', async () => {
  const rooms = memoryStore()
  assert.equal(await saveRoom(ROOM, { seq: 4, questions: [] }, rooms), true)
  assert.deepEqual(await loadRoom(ROOM, rooms, memoryStorage()), { seq: 4, questions: [] })
})

test('nothing saved, or unreadable, gives an empty room', async () => {
  const legacy = memoryStorage()
  assert.deepEqual(await loadRoom(ROOM, memoryStore(), legacy), {})
  legacy.setItem(KEY, '{not json')
  assert.deepEqual(await loadRoom(ROOM, memoryStore(), legacy), {})
})

test('a room left in localStorage by an earlier version is moved, then erased', async () => {
  const rooms = memoryStore()
  const legacy = memoryStorage()
  legacy.setItem(KEY, JSON.stringify({ seq: 9, history: [] }))
  assert.deepEqual(await loadRoom(ROOM, rooms, legacy), { seq: 9, history: [] })
  assert.equal(legacy.getItem(KEY), null)
  assert.deepEqual(rooms.map.get(KEY), { seq: 9, history: [] })
})

test('a full store says so, and keeps the old copy', async () => {
  const legacy = memoryStorage()
  legacy.setItem(KEY, JSON.stringify({ seq: 2 }))
  assert.deepEqual(await loadRoom(ROOM, fullStore(), legacy), { seq: 2 })
  assert.notEqual(legacy.getItem(KEY), null)
  assert.equal(await saveRoom(ROOM, { seq: 3 }, fullStore()), false)
})

const id = c => c.repeat(32)
const poll = question => ({ id: 'p1', question, options: ['a', 'b'], open: false })

test('the rooms of this browser are listed, latest first, without the empty ones', async () => {
  const rooms = memoryStore()
  await saveRoom(id('a'), { history: [poll('First?'), poll('Second?')], poll: null, questions: [], savedAt: 100 }, rooms)
  await saveRoom(id('b'), { history: [], poll: null, questions: [], savedAt: 900 }, rooms)
  await saveRoom(id('c'), { history: [], poll: poll('Now?'), questions: [{ id: 'q', text: 'Why?', at: 5 }], savedAt: 300 }, rooms)
  // From a version that did not say when it saved.
  await saveRoom(id('d'), { history: [], poll: null, questions: [{ id: 'q', text: 'Why?', at: 200 }] }, rooms)
  await saveRoom(id('e'), 'not a room', rooms)
  assert.deepEqual(await recentRooms(rooms), [
    { roomId: id('c'), title: 'Now?', polls: 1, questions: 1, at: 300 },
    { roomId: id('d'), title: 'Why?', polls: 0, questions: 1, at: 200 },
    { roomId: id('a'), title: 'First?', polls: 2, questions: 0, at: 100 },
  ])
  assert.equal((await recentRooms(rooms, 2)).length, 2)
})

test('a store that cannot be read lists nothing', async () => {
  assert.deepEqual(await recentRooms({ entries: async () => { throw new Error('blocked') } }), [])
})

test('a room is called deleted only once it is, key included', async () => {
  const [rooms, keys] = [memoryStore(), memoryStore()]
  for (const c of ['a', 'b']) {
    await saveRoom(id(c), { seq: 1 }, rooms)
    await keys.set(`ephemeral-host-${id(c)}`, {})
  }
  const stuck = { delete: async () => { throw new Error('blocked') } }
  assert.equal(await forgetRoom(id('a'), stuck, keys), false)
  assert.equal(keys.map.size, 2)
  assert.equal(await forgetRoom(id('a'), rooms, keys), true)
  assert.deepEqual([...rooms.map.keys()], [`ephemeral-state-${id('b')}`])
  assert.deepEqual([...keys.map.keys()], [`ephemeral-host-${id('b')}`])
})
