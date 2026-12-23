import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinUrl, roomIdIn } from '../room/protocol.js'

test('the shared link holds the room and nothing else', () => {
  const from = url => joinUrl(new URL(url))
  assert.equal(from('https://a.test/x/room/?note=private&utm_source=mail#abc'), 'https://a.test/x/room/#abc')
  assert.equal(from('http://localhost:8000/room/#abc'), 'http://localhost:8000/room/#abc')
})

const ID = '0123456789abcdef'.repeat(2)

test('a room link is read whatever an app glued to it', () => {
  for (const hash of [ID, `#${ID}`, ID.toUpperCase(), `${ID}.`, `${ID})`, `%20${ID}`, `${ID}%E2%80%8B`, `\u200b${ID}`, `${ID}?fbclid=abc`, `${ID}&utm_source=x`, `${ID}%`]) {
    assert.equal(roomIdIn(hash), ID, hash)
  }
})

test('a link that lost a part, or has too much, is not a room', () => {
  for (const hash of ['', 'new', ID.slice(1), `${ID}0`, `${ID}z`, `x${ID}`, ID.replace('0', 'g')]) {
    assert.equal(roomIdIn(hash), null, hash)
  }
})
