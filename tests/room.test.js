// The presenter's page and a phone, talking to each other (tests/pages.js).
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { advance, connect, disconnect, disk, newPage, settle } from './pages.js'
import { memoryStorage } from './helpers.js'

let roomId
beforeEach(async () => {
  disk.failing = { get: 0, put: 0 }
  globalThis.localStorage = memoryStorage()
  globalThis.sessionStorage = memoryStorage()
  const { createHost } = await newPage('setup').load('room/identity.js')
  roomId = await createHost()
})

async function presenter(peerId = 'host') {
  const page = newPage(peerId)
  const [{ startHost }, { loadHost }] = [await page.load('room/host.js'), await page.load('room/identity.js')]
  await startHost(page.app, roomId, await loadHost(roomId))
  await advance(1000)
  page.status = () => page.$('.host-status').textContent
  page.openPoll = async (question, ...options) => {
    const form = page.$('.poll-form') ?? (page.$$('.btn').find(b => b.textContent === 'New poll').click(), page.$('.poll-form'))
    form.elements.question.value = question
    options.forEach((o, i) => (form.elements[`option${i}`].value = o))
    form.dispatch('submit')
    await settle()
  }
  page.bars = () => page.$$('.bar-count').map(e => e.textContent)
  page.pollId = () => disk.stores.rooms.get(`ephemeral-state-${roomId}`).poll.id
  return page
}

async function phone(peerId = 'phone') {
  const page = newPage(peerId)
  const { startAudience } = await page.load('room/audience.js')
  startAudience(page.app, roomId)
  page.status = () => page.$('.status').dataset.state
  page.poll = () => page.$('.poll-question')?.textContent ?? page.$('.empty-title').textContent
  page.note = () => page.$('.poll-meta')?.textContent
  page.option = i => page.$$('.option')[i]
  page.ask = async text => {
    page.$('#ask-text').value = text
    page.$('.ask').dispatch('submit')
    await settle()
  }
  return page
}

test('a vote is called counted once the presenter counted it, not before', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  assert.equal(guest.status(), 'live')
  await host.openPoll('Ready?', 'Yes', 'No')
  await advance(500)

  guest.option(0).click()
  assert.doesNotMatch(guest.note(), /counted/i)
  await settle()
  assert.match(guest.note(), /^Vote counted/)
  assert.deepEqual(host.bars(), ['1 · 100%', '0 · 0%'])

  // Lost on the way: Trystero does not tell, so the phone must not pretend.
  guest.fate = name => (name === 'vote' ? 'lose' : 'deliver')
  guest.option(1).click()
  await advance(1000)
  assert.match(guest.note(), /^Not confirmed/)
  assert.deepEqual(host.bars(), ['1 · 100%', '0 · 0%'])
  guest.fate = () => 'deliver'
  guest.option(1).click()
  await advance(1000)
  assert.match(guest.note(), /^Vote counted/)
  assert.deepEqual(host.bars(), ['0 · 0%', '1 · 100%'])

  // The answer lost, the vote is sent again: counted once, and said so.
  host.fate = name => (name === 'counted' ? 'lose' : 'deliver')
  guest.option(0).click()
  await advance(1000)
  assert.match(guest.note(), /^Not confirmed/)
  host.fate = () => 'deliver'
  guest.option(0).click()
  await advance(1000)
  assert.match(guest.note(), /^Vote counted/)
  assert.deepEqual(host.bars(), ['1 · 100%', '0 · 0%'])
})

test('a vote that could not be sent is not kept', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await host.openPoll('Ready?', 'Yes', 'No')
  await advance(500)
  const saved = () => JSON.parse(localStorage.getItem(`ephemeral-me-${roomId}`))

  guest.fate = () => 'reject'
  guest.option(1).click()
  await settle()
  assert.match(guest.note(), /not sent/)
  assert.equal(guest.option(1).attributes.get('aria-pressed'), 'false')
  assert.deepEqual(saved().votes, {})

  guest.fate = () => 'deliver'
  await advance(1000)
  guest.option(0).click()
  await settle()
  guest.fate = () => 'reject'
  guest.option(1).click()
  await advance(1000)
  assert.equal(guest.option(0).attributes.get('aria-pressed'), 'true')
  assert.deepEqual(saved().votes, { [host.pollId()]: 0 })
  assert.deepEqual(saved().counted, { [host.pollId()]: 0 })
})

test('a phone does not take a new poll for one that the presenter lost', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  disk.failing.put = Infinity // the browser refuses to save, and the page reloads
  await host.openPoll('Ready?', 'Yes', 'No')
  await advance(500)
  guest.option(0).click()
  await advance(1000)
  assert.match(guest.note(), /^Vote counted/)
  disconnect(host, guest)
  disk.failing.put = 0

  const reloaded = await presenter('host2')
  connect(reloaded, guest)
  await reloaded.openPoll('Ready?', 'Yes', 'No')
  await advance(500)
  assert.deepEqual(reloaded.bars(), ['0 · 0%', '0 · 0%'])
  assert.equal(guest.note(), 'Tap an option to vote.')
})

test('a question that could not be sent is given back', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  guest.fate = () => 'reject'
  await guest.ask('Why?')
  assert.match(guest.$('.ask-note').textContent, /^Not sent/)
  assert.equal(guest.$('#ask-text').value, 'Why?')
  guest.fate = () => 'deliver'
  await advance(1000)
  await guest.ask('Why?')
  assert.match(guest.$('.ask-note').textContent, /^Sent/)
  await advance(500)
  assert.equal(guest.$('.ask-note').textContent, '')
  assert.equal(guest.$('.question-text').textContent, 'Why?')
})

test('a phone that reconnects shows the current poll, not the one from before', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await host.openPoll('First?', 'a', 'b')
  await advance(500)
  assert.equal(guest.poll(), 'First?')

  disconnect(host, guest)
  assert.equal(guest.status(), 'away')
  await host.openPoll('Second?', 'c', 'd')
  await advance(500)
  // The same peer ID, new certificates, and the state arrives before the hello.
  connect(host, guest)
  await advance(500)
  assert.equal(guest.status(), 'live')
  assert.equal(guest.poll(), 'Second?')
  guest.option(1).click()
  await settle()
  assert.deepEqual(host.bars(), ['0 · 0%', '1 · 100%'])

  // Nothing changed meanwhile: the same state comes again, and is shown.
  disconnect(host, guest)
  await advance(500)
  connect(host, guest)
  await advance(500)
  assert.equal(guest.poll(), 'Second?')
})

test('a phone shows no old poll as current while the new state is on its way', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await host.openPoll('First?', 'a', 'b')
  await advance(500)
  disconnect(host, guest)
  host.fate = name => (name === 'state' ? 'lose' : 'deliver')
  connect(host, guest)
  await advance(500)
  assert.equal(guest.status(), 'live')
  assert.equal(guest.poll(), 'Waiting for the presenter’s screen.')
})

test('someone else’s state does not take the place of the presenter’s', async () => {
  const [host, guest, other] = [await presenter(), await phone(), await phone('other')]
  await host.openPoll('Real?', 'a', 'b')
  await advance(500)
  connect(guest, other)
  guest.held = []
  connect(host, guest)
  await advance(200)
  const held = guest.held
  guest.held = null
  const [state] = held.filter(([name]) => name === 'state')
  guest.receive(...state)
  guest.receive('state', { payload: '{}', sig: 'ab' }, 'other')
  held.filter(m => m !== state).forEach(m => guest.receive(...m))
  await advance(500)
  assert.equal(guest.poll(), 'Real?')
})

test('one participant, one vote: also when the voter ID comes and goes', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await host.openPoll('Ready?', 'Yes', 'No')
  await advance(500)
  const pollId = host.pollId()
  host.receive('vote', { pollId, option: 0, voter: 'abc' }, 'phone')
  host.receive('vote', { pollId, option: 0 }, 'phone')
  host.receive('vote', { pollId, option: 0, voter: 'def' }, 'phone')
  await settle()
  assert.deepEqual(host.bars(), ['1 · 100%', '0 · 0%'])
})

test('nobody can lock a phone out by using its peer ID first', async () => {
  const [host, mallory, guest] = [await presenter(), await phone('phone'), await phone('phone')]
  await host.openPoll('Ready?', 'Yes', 'No')
  connect(host, mallory)
  host.receive('vote', { pollId: host.pollId(), option: 0, voter: 'mallory' }, 'phone')
  await settle()
  disconnect(host, mallory)
  connect(host, guest)
  await advance(500)
  guest.option(1).click()
  await settle()
  assert.match(guest.note(), /^Vote counted/)
  // And it stays the same participant when it reconnects.
  disconnect(host, guest)
  connect(host, guest)
  await advance(1500)
  guest.option(0).click()
  await settle()
  assert.deepEqual(host.bars(), ['2 · 100%', '0 · 0%'])
})

test('a change is on disk right away, not at the next broadcast', async () => {
  const host = await presenter()
  await host.openPoll('First?', 'a', 'b')
  await advance(500)
  await host.openPoll('Second?', 'c', 'd') // and the page reloads here
  assert.equal((await presenter()).$('.poll-question').textContent, 'Second?')
})

test('a connection to the disk that the browser closed is opened again', async () => {
  const host = await presenter()
  await host.openPoll('First?', 'a', 'b')
  disk.closed++
  await host.openPoll('Second?', 'c', 'd')
  assert.equal(host.status(), 'Waiting for the first person to join.')
  await host.openPoll('Third?', 'e', 'f')
  assert.equal((await presenter()).$('.poll-question').textContent, 'Third?')
})

test('a room that cannot be read is left alone', async () => {
  await (await presenter()).openPoll('Keep me', 'a', 'b')
  await advance(500)
  const start = async () => {
    const page = newPage('again')
    const { loadHost } = await page.load('room/identity.js')
    const host = await loadHost(roomId)
    disk.failing.get = failures
    await (await page.load('room/host.js')).startHost(page.app, roomId, host)
    return page.$('.poll-question').textContent
  }
  let failures = 1 // a passing failure: it reads again
  assert.equal(await start(), 'Keep me')
  await advance(1000)

  const before = structuredClone(disk.stores.rooms)
  failures = 2
  await assert.rejects(start(), { name: 'RoomUnreadable' })
  await advance(1000)
  assert.deepEqual(disk.stores.rooms, before)
})

test('the presenter hears about relays that do not answer', async () => {
  const host = await presenter()
  assert.equal(host.status(), 'Waiting for the first person to join.')
  host.sockets['wss://relay.test'].readyState = 3
  await advance(5000)
  assert.equal(host.status(), 'Waiting for the first person to join.')
  await advance(8000)
  assert.match(host.status(), /^No signaling relay answers, so nobody can join/)
  assert.equal(host.$('.host-status').dataset.tone, 'warn')
  connect(host, await phone())
  assert.match(host.status(), /nobody else can join/)
  host.sockets['wss://relay.test'].readyState = 1
  await advance(1000)
  assert.match(host.status(), /^Live/)
  assert.equal(host.$('.host-status').dataset.tone, undefined)
})

test('the presenter hears that the room is not saved, until it is', async () => {
  const host = await presenter()
  disk.failing.put = 1
  await host.openPoll('Q?', 'a', 'b')
  assert.match(host.status(), /not saving the room/)
  await host.openPoll('R?', 'a', 'b')
  assert.equal(host.status(), 'Waiting for the first person to join.')
})

test('a phone does not blame the presenter while no relay answers', async () => {
  const guest = newPage('phone')
  guest.sockets['wss://relay.test'].readyState = 0
  const { startAudience } = await guest.load('room/audience.js')
  startAudience(guest.app, roomId)
  const status = () => guest.$('.status').dataset.state
  await advance(5000)
  assert.equal(status(), 'connecting')
  await advance(20_000)
  assert.equal(status(), 'unreachable')
  assert.equal(guest.$('.rejoin').hidden, false)
  guest.sockets['wss://relay.test'].readyState = 1
  await advance(1000)
  assert.equal(status(), 'missing')
  connect(await presenter(), guest)
  await advance(500)
  assert.equal(status(), 'live')
})

test('200 questions of 200 quotation marks still reach the phones', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  for (let i = 0; i < 200; i++) {
    host.receive('ask', { id: `q${i}`, text: '"'.repeat(200), voter: `v${i % 20}` }, `peer${i}`)
  }
  await host.openPoll('Still there?', 'a', 'b')
  await advance(1000)
  assert.equal(host.$$('.question').length, 200)
  assert.equal(guest.poll(), 'Still there?')
  const shown = guest.$$('.question').length
  assert.ok(shown > 100, `${shown} questions`)
  assert.match(guest.app.textContent, new RegExp(`${200 - shown} more questions are only on the presenter’s screen`))
})

test('a question that comes in does not touch the poll being typed', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  const form = host.$('.poll-form')
  let moved = 0 // a browser drops the focus of a form taken out of the page
  form.remove = () => moved++
  await guest.ask('Why?')
  await advance(500)
  assert.equal(host.$('.question-text').textContent, 'Why?')
  assert.equal(moved, 0)
})

/** A finger on an element, on its way down or up. */
const finger = (type, target) => {
  for (const f of document.listeners[type] ?? []) f({ type, target })
}

test('what is under a finger stays there until the finger leaves', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await host.openPoll('Ready?', 'Yes', 'No')
  await advance(500)
  const option = guest.option(1)
  finger('pointerdown', option)
  host.receive('vote', { pollId: host.pollId(), option: 0, voter: 'other' }, 'other')
  await advance(500)
  assert.equal(guest.option(1), option, 'the option was replaced under the finger')
  finger('pointerup', option)
  option.click()
  await advance(500)
  assert.match(guest.note(), /^Vote counted/)
  assert.deepEqual(host.bars(), ['1 · 50%', '1 · 50%'])
  assert.deepEqual(guest.$$('.option-count').map(e => e.textContent), ['50%', '50%'])
})

test('a question that got lost can be sent again, and is there once', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  const [note, again] = [guest.$('.ask-note'), guest.$('.ask').querySelector('.chip-btn')]
  assert.equal(again?.hidden, true)
  guest.fate = name => (name === 'ask' ? 'lose' : 'deliver')
  await guest.ask('Why?')
  await advance(9000)
  assert.match(note.textContent, /does not show your question yet/)
  assert.equal(again.hidden, false)
  guest.fate = () => 'deliver'
  again.click()
  again.click()
  await advance(500)
  assert.deepEqual(host.$$('.question-text').map(e => e.textContent), ['Why?'])
  assert.equal(note.textContent, '')
  assert.equal(again.hidden, true)
  await advance(9000)
  assert.equal(note.textContent, '')
})

test('an upvote is shown as counted once the presenter counted it, not before', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  await guest.ask('When is lunch?')
  await advance(1000)
  globalThis.localStorage = memoryStorage() // another phone: the question is not its own
  const saved = () => JSON.parse(localStorage.getItem(`ephemeral-me-${roomId}`))
  const reader = await phone('reader')
  connect(host, reader)
  await advance(500)
  const button = page => page.$('.upvote')
  const pressed = page => button(page).attributes.get('aria-pressed')

  // It could not leave the phone: as if it was never tapped.
  reader.fate = () => 'reject'
  button(reader).click()
  assert.equal(pressed(reader), 'false')
  await advance(1000)
  assert.equal(pressed(reader), 'false')
  assert.equal(button(reader).disabled, false)
  assert.deepEqual([saved().upvoted, saved().unconfirmed], [[], []])

  // Lost on the way: Trystero does not tell, so the phone must not pretend.
  reader.fate = name => (name === 'upvote' ? 'lose' : 'deliver')
  button(reader).click()
  await advance(1000)
  assert.equal(pressed(reader), 'false')
  assert.equal(button(reader).disabled, true)
  await advance(8000)
  assert.equal(button(reader).disabled, false)
  assert.match(reader.$('.question').textContent, /not confirmed/)
  assert.equal(button(reader).textContent, '0')

  // The answer lost: sent again, it is counted once.
  reader.fate = () => 'deliver'
  host.fate = name => (name === 'upvoted' ? 'lose' : 'deliver')
  button(reader).click()
  await advance(9000)
  assert.equal(pressed(reader), 'false')
  host.fate = () => 'deliver'
  button(reader).click()
  await advance(1000)
  assert.equal(pressed(reader), 'true')
  assert.doesNotMatch(reader.$('.question').textContent, /not confirmed/)
  assert.equal(button(reader).textContent, '1')
  assert.deepEqual([saved().upvoted.length, saved().unconfirmed], [1, []])

  // What a page from before saved is taken as it stood, and it reads what this one saves.
  localStorage.setItem(`ephemeral-me-${roomId}`, JSON.stringify({ ...saved(), unconfirmed: undefined }))
  const back = await phone('back')
  connect(host, back)
  await advance(500)
  assert.equal(pressed(back), 'true')
})

test('upvotes that the network delivered in a bunch all count', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  for (const text of ['One', 'Two', 'Three', 'Four']) {
    await guest.ask(text)
    await advance(1500)
  }
  globalThis.localStorage = memoryStorage() // another phone: these questions are not its own
  const reader = await phone('reader')
  connect(host, reader)
  await advance(500)
  const upvote = text => reader.$$('.question').find(q => q.textContent.includes(text)).querySelector('.upvote').click()

  // The phone keeps to its pace: three at once, the fourth a second later. The first three are slow.
  host.held = []
  for (const text of ['One', 'Two', 'Three']) upvote(text)
  await advance(400)
  const late = host.held
  host.held = null
  for (const m of late) host.receive(...m)
  await advance(600)
  upvote('Four')
  await advance(1000)
  assert.deepEqual(host.$$('.question-votes').map(e => e.textContent), ['1', '1', '1', '1'])
  assert.deepEqual(reader.$$('.upvote').map(e => e.textContent), ['1', '1', '1', '1'])
})

test('a phone at its ten questions is told so, not to send again', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  const [note, again] = [guest.$('.ask-note'), guest.$('.ask').querySelector('.chip-btn')]
  for (let i = 1; i <= 9; i++) {
    await guest.ask(`Question ${i}?`)
    await advance(10_000)
  }
  // The next two leave before the presenter's screen shows the tenth.
  await guest.ask('Question 10?')
  await guest.ask('Question 11?')
  await advance(9000)
  assert.equal(host.$$('.question').length, 10)
  assert.match(note.textContent, /already have 10 questions/)
  assert.equal(again.hidden, true)

  await guest.ask('Question 12?')
  assert.match(note.textContent, /already have 10 questions/)
  assert.equal(guest.$('#ask-text').value, 'Question 12?')
  await advance(9000)
  assert.equal(again.hidden, true)
})

test('a question the presenter hid still counts, and the phone says so', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  for (let i = 1; i <= 10; i++) {
    await guest.ask(`Question ${i}?`)
    await advance(10_000)
  }
  host.$$('.chip-btn').find(b => b.textContent === 'Hide' || b.html?.includes('Hide')).click()
  await advance(500)
  assert.equal(guest.$$('.question').length, 9)

  const refused = async page => {
    const [note, again] = [page.$('.ask-note'), page.$('.ask').querySelector('.chip-btn')]
    await page.ask('One more?')
    await advance(9000)
    assert.match(note.textContent, /already have 10 questions.*hid/)
    assert.equal(again.hidden, true)
  }
  await refused(guest)
  assert.equal(host.$$('.question').length, 10)

  // The phone still knows once its page was loaded again.
  disconnect(host, guest)
  const back = await phone('again')
  connect(host, back)
  await advance(500)
  await refused(back)
})

test('a phone is told that the presenter has no room for more questions', async () => {
  const [host, guest] = [await presenter(), await phone()]
  connect(host, guest)
  await advance(500)
  for (let i = 0; i < 200; i++) {
    host.receive('ask', { id: `q${i}`, text: 'Why?', voter: `v${i % 20}` }, `peer${i}`)
  }
  await advance(1000)
  await guest.ask('Me too?')
  await advance(9000)
  assert.match(guest.$('.ask-note').textContent, /list is full/)
  assert.equal(guest.$('.ask').querySelector('.chip-btn').hidden, true)
})

test('a question being typed survives a reload, until it is sent', async () => {
  const [host, guest] = [await presenter(), await phone()]
  guest.$('#ask-text').value = 'Half a quest'
  guest.$('#ask-text').dispatch('input')
  const reloaded = await phone('phone2')
  assert.equal(reloaded.$('#ask-text').value, 'Half a quest')
  connect(host, reloaded)
  await advance(500)
  await reloaded.ask('Half a question?')
  assert.equal((await phone('phone3')).$('#ask-text').value, '')
})

test('a refused copy says so and shows the link', async () => {
  const host = await presenter()
  host.$('.link-copy').click() // Node has no clipboard
  await settle()
  assert.match(host.$('.link-note').textContent, /refused/)
  const field = host.$('.join').querySelector('.input')
  assert.equal(field.hidden, false)
  assert.equal(field.attributes.get('value'), 'https://example.test/room/')
})

test('presentation mode keeps a way out where there is no full screen', async () => {
  const host = await presenter()
  const toggle = host.$('[aria-label="Presentation mode"]')
  toggle.click()
  await settle()
  assert.equal(host.$('.stage').dataset.present, 'true')
  assert.equal(host.$('.stage').dataset.windowed, '')
  toggle.click()
  await settle()
  assert.equal(host.$('.stage').dataset.present, 'false')
  assert.equal(host.$('.stage').dataset.windowed, undefined)
})

test('"New room" asks before it leaves a room that is in use', async () => {
  let asked = 0
  globalThis.confirm = () => (asked++, false)
  const host = await presenter()
  host.$('.tool-text').click()
  assert.equal(asked, 0)
  await host.openPoll('Ready?', 'Yes', 'No')
  host.$('.tool-text').click()
  assert.equal(asked, 1)
})
