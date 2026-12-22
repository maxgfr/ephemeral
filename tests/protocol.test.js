import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinUrl } from '../room/protocol.js'

test('the shared link holds the room and nothing else', () => {
  const from = url => joinUrl(new URL(url))
  assert.equal(from('https://a.test/x/room/?note=private&utm_source=mail#abc'), 'https://a.test/x/room/#abc')
  assert.equal(from('http://localhost:8000/room/#abc'), 'http://localhost:8000/room/#abc')
})
