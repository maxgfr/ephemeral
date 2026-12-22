import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../room/store.js'
import { validAsk, validSigned, validState } from '../room/validate.js'

test('one vote per peer, and a revote replaces the previous one', () => {
  const s = createStore()
  const poll = s.openPoll('Rust?', ['Yes', 'No', 'Maybe'])
  assert.equal(s.vote('a', { pollId: poll.id, option: 0 }), true)
  assert.equal(s.vote('b', { pollId: poll.id, option: 0 }), true)
  assert.deepEqual(s.tally(), [2, 0, 0])
  assert.equal(s.vote('a', { pollId: poll.id, option: 2 }), true)
  assert.deepEqual(s.tally(), [1, 0, 1])
  assert.equal(s.vote('a', { pollId: poll.id, option: 2 }), false) // no change
})

test('votes for another poll, a closed poll or an invalid option are ignored', () => {
  const s = createStore()
  const p1 = s.openPoll('One?', ['a', 'b'])
  assert.equal(s.vote('a', { pollId: 'nope', option: 0 }), false)
  assert.equal(s.vote('a', { pollId: p1.id, option: 2 }), false)
  s.closePoll()
  assert.equal(s.vote('a', { pollId: p1.id, option: 0 }), false)
  const p2 = s.openPoll('Two?', ['c', 'd'])
  assert.notEqual(p2.id, p1.id)
  assert.deepEqual(s.tally(), [0, 0]) // new poll starts empty
})

test('questions: dedupe by id, one upvote per peer', () => {
  const s = createStore()
  assert.equal(s.ask('a', { id: 'q1', text: 'First' }), true)
  assert.equal(s.ask('a', { id: 'q1', text: 'Again' }), false)
  assert.equal(s.upvote('b', { questionId: 'q1' }), true)
  assert.equal(s.upvote('b', { questionId: 'q1' }), false)
  assert.equal(s.upvote('c', { questionId: 'missing' }), false)
  assert.equal(s.snapshot().questions[0].votes, 1)
})

test('snapshot sorts by votes, puts answered last and drops hidden ones', () => {
  const s = createStore()
  s.ask('a', { id: 'q1', text: 'low' })
  s.ask('a', { id: 'q2', text: 'high' })
  s.ask('a', { id: 'q3', text: 'answered' })
  s.ask('a', { id: 'q4', text: 'spam' })
  for (const p of ['x', 'y']) s.upvote(p, { questionId: 'q2' })
  for (const p of ['x', 'y', 'z']) s.upvote(p, { questionId: 'q3' })
  s.setAnswered('q3', true)
  s.setHidden('q4', true)
  const ids = s.snapshot().questions.map(q => q.id)
  assert.deepEqual(ids, ['q2', 'q1', 'q3'])
  assert.equal(s.snapshot().questions.at(-1).answered, true)
})

test('snapshot increments seq and never leaks peer ids', () => {
  const s = createStore()
  s.openPoll('Q', ['a', 'b'])
  s.vote('peer-secret', { pollId: s.snapshot().poll.id, option: 1 })
  s.ask('peer-secret', { id: 'q1', text: 'hi' })
  const a = s.snapshot()
  const b = s.snapshot()
  assert.equal(b.seq, a.seq + 1)
  assert.equal(JSON.stringify(b).includes('peer-secret'), false)
})

test('toJSON / createStore(saved) round-trips, seq included', () => {
  const s = createStore()
  const poll = s.openPoll('Q', ['a', 'b'])
  s.vote('a', { pollId: poll.id, option: 1 })
  s.ask('a', { id: 'q1', text: 'hi' })
  s.upvote('b', { questionId: 'q1' })
  s.snapshot()
  const restored = createStore(JSON.parse(JSON.stringify(s.toJSON())))
  assert.deepEqual(restored.tally(), [0, 1])
  assert.equal(restored.upvote('b', { questionId: 'q1' }), false)
  assert.equal(restored.snapshot().seq, s.snapshot().seq)
})

test('createStore tolerates corrupt saved data', () => {
  assert.doesNotThrow(() => createStore({ questions: 'nope', seq: 'x' }))
  assert.equal(createStore({ seq: 'x' }).snapshot().seq, 1)
})

test('per-peer question cap keeps one peer from flooding the list', () => {
  const s = createStore()
  let accepted = 0
  for (let i = 0; i < 30; i++) accepted += s.ask('flood', { id: `q${i}`, text: 'spam' })
  assert.equal(accepted, 10)
})

test('a voter who reloads (new peerId, same voter id) replaces their vote', () => {
  const s = createStore()
  const poll = s.openPoll('Q', ['a', 'b'])
  const before = s.identify('peer-1', 'voter1')
  assert.equal(s.vote(before, { pollId: poll.id, option: 0 }), true)
  const after = s.identify('peer-2', 'voter1') // same phone after a reload
  assert.equal(after, before)
  assert.equal(s.vote(after, { pollId: poll.id, option: 1 }), true)
  assert.deepEqual(s.tally(), [0, 1])
})

test('a peer cannot switch voter ids to vote twice', () => {
  const s = createStore()
  assert.equal(s.identify('peer-1', 'voterA'), 'voterA')
  assert.equal(s.identify('peer-1', 'voterB'), null)
  assert.equal(s.identify('peer-1', 'voterA'), 'voterA')
})

test('without a voter id, the peerId is the key', () => {
  const s = createStore()
  assert.equal(s.identify('peer-1', undefined), 'peer-1')
})

test('upvotes and the question cap follow the voter across reloads', () => {
  const s = createStore()
  s.ask(s.identify('p1', 'v1'), { id: 'q1', text: 'hi' })
  assert.equal(s.upvote(s.identify('p2', 'v2'), { questionId: 'q1' }), true)
  assert.equal(s.upvote(s.identify('p3', 'v2'), { questionId: 'q1' }), false)
})

test('finished polls are kept in history with their final tally', () => {
  const s = createStore()
  const p1 = s.openPoll('First?', ['a', 'b'])
  s.vote('x', { pollId: p1.id, option: 1 })
  s.closePoll()
  s.openPoll('Second?', ['c', 'd'])
  s.clearPoll()
  const h = s.history()
  assert.equal(h.length, 2)
  assert.deepEqual(h[0], { id: p1.id, question: 'First?', options: ['a', 'b'], tally: [0, 1] })
  assert.equal(h[1].question, 'Second?')
  // the history survives a reload of the presenter tab
  assert.equal(createStore(JSON.parse(JSON.stringify(s.toJSON()))).history().length, 2)
})

test('an empty poll replaced by another is still recorded', () => {
  const s = createStore()
  s.openPoll('Nobody voted', ['a', 'b'])
  s.openPoll('Next', ['c', 'd'])
  assert.deepEqual(s.history().map(p => p.question), ['Nobody voted'])
})

test('one identity per connection, with or without the voter id', () => {
  const s = createStore()
  assert.equal(s.identify('p1', 'voterA'), 'voterA')
  assert.equal(s.identify('p1', undefined), 'voterA')
  assert.equal(s.identify('p2', undefined), 'p2')
  assert.equal(s.identify('p2', 'voterB'), null)
  s.forget('p1')
  assert.equal(s.identify('p1', 'voterC'), 'voterC')
})

test('every finished poll stays in the history, after a reload too', () => {
  let s = createStore()
  for (let i = 1; i <= 60; i++) s.openPoll(`Poll ${i}`, ['a', 'b'])
  s.clearPoll()
  s = createStore(JSON.parse(JSON.stringify(s.toJSON())))
  assert.deepEqual(s.history().map(p => p.question), Array.from({ length: 60 }, (_, i) => `Poll ${i + 1}`))
})

test('a snapshot of the largest accepted inputs is one that phones accept', () => {
  for (const char of ['"', '\\', '\ud800', 'é', 'a']) {
    const s = createStore()
    s.openPoll(char.repeat(200), Array(4).fill(char.repeat(80)))
    let accepted = 0
    for (let i = 0; i < 200; i++) {
      const q = validAsk({ id: `${i}`.padStart(32, 'x'), text: char.repeat(200) })
      accepted += s.ask(`v${i % 20}`, q)
    }
    assert.equal(accepted, 200)
    const { questions, more = 0, ...rest } = s.snapshot()
    const payload = JSON.stringify({ session: 'f'.repeat(32), ...rest, questions, more })
    assert.ok(validSigned({ payload, sig: 'ab' }), `${payload.length} characters`)
    assert.ok(validState(JSON.parse(payload)))
    assert.equal(questions.length + more, 200)
    assert.equal(s.allQuestions().length, 200)
    // Cut only when needed, and not more than needed.
    if (more) assert.ok(payload.length + JSON.stringify(questions[0]).length > 63_700, `${payload.length} characters`)
  }
})
