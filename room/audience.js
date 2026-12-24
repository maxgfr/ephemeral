// Audience screen: a phone in one hand. Reactions at thumb reach, the poll
// when one is open, questions one tab away, and a connection state that
// always says what is going on.
import { openRoom } from '../core/mesh.js'
import { floatEmoji } from '../core/float.js'
import { limiter } from '../core/ratelimit.js'
import { isAllowed } from '../core/emoji.js'
import { randomId } from '../core/ids.js'
import { h, putOff, replaceKeepingFocus } from './dom.js'
import { icons } from './icons.js'
import { isOldHello, verifyHello } from './identity.js'
import { channelOf, provenChannel } from './channel.js'
import { validSigned, validState, validUpvote, validVote, MAX_PER_PEER, MAX_QUESTIONS, MAX_TEXT } from './validate.js'
import { roomName, REACTIONS, HELLO_TIMEOUT_MS, CHALLENGE_MS, RELAY_GRACE_MS, LIMITS } from './protocol.js'

const STATUS = {
  connecting: 'Joining the room…',
  live: 'Connected',
  away: 'Connection to the presenter lost. Waiting for it to come back…',
  missing: 'Presenter not found. The room only exists while the presenter’s screen is open. Still trying.',
  reconnecting: 'Reconnecting…',
  unreachable: 'No signaling relay answers, so the presenter cannot be found. Check the network. Still trying.',
  outdated: 'The presenter’s page is out of date. Ask them to reload it: the room and its link stay the same.',
}

// Kept on this phone only: what I voted (and what the presenter's screen said
// it counted), asked (and which of these it had) and upvoted (and which of
// these it did not confirm), plus a random voter id so a reload replaces my
// vote instead of adding one.
function remember(key, fallback) {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }
  } catch {
    return fallback
  }
}

// How long a question may take to show up before the phone offers to send it again.
const UNSEEN_MS = 8_000

export function startAudience(app, roomId) {
  const mesh = openRoom(roomName(roomId))
  const memKey = `ephemeral-me-${roomId}`
  const me = remember(memKey, { votes: {}, counted: {}, asked: [], added: [], upvoted: [], unconfirmed: [], voter: randomId(8) })
  const save = () => {
    try {
      localStorage.setItem(memKey, JSON.stringify(me))
    } catch {}
  }
  save()

  let hostPeerId = null
  let hostKey = null // the certificate the presenter's connection was proven with
  let session = null
  let verify = null
  let lastSeq = -1
  let state = null
  const pending = new Map() // peerId -> a state that arrived before its hello
  let status = 'connecting'
  let tab = 'poll'
  let lastPollId = null

  /* ---------- Layout ---------- */

  const layer = h('div', { class: 'float-layer', 'aria-hidden': 'true' })
  const statusDot = h('span', { class: 'status-dot', 'aria-hidden': 'true' })
  const statusText = h('span', { class: 'status-text' })
  const statusCount = h('span', { class: 'status-count num' })
  // Shown when a connection doesn't come back on its own (iOS after a lock).
  const rejoin = h('button', { class: 'rejoin', type: 'button', hidden: true, onclick: () => location.reload() }, 'Rejoin')
  const statusBar = h('header', { class: 'status' },
    statusDot, h('span', { class: 'status-msg', role: 'status', 'aria-live': 'polite' }, statusText, statusCount), rejoin)

  const tabPoll = h('button', { class: 'tab', type: 'button', role: 'tab', id: 'tab-poll', 'aria-controls': 'view-poll', onclick: () => setTab('poll') }, 'Poll')
  const qBadge = h('span', { class: 'tab-badge num' })
  const tabQ = h('button', { class: 'tab', type: 'button', role: 'tab', id: 'tab-q', 'aria-controls': 'view-q', onclick: () => setTab('questions') }, 'Questions', qBadge)
  const viewPoll = h('section', { class: 'view', id: 'view-poll', role: 'tabpanel', 'aria-labelledby': 'tab-poll' })
  const viewQ = h('section', { class: 'view', id: 'view-q', role: 'tabpanel', 'aria-labelledby': 'tab-q' })

  const reactBar = h('nav', { class: 'react-bar', 'aria-label': 'Send a reaction' },
    REACTIONS.map(emoji => h('button', { class: 'react', type: 'button', 'aria-label': `React with ${emoji}`, onclick: () => react(emoji) }, emoji)))

  app.replaceChildren(
    h('div', { class: 'phone' },
      statusBar,
      h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Room' }, tabPoll, tabQ),
      viewPoll,
      viewQ,
      h('p', { class: 'privacy' }, 'People in this room can see your IP address, as with any peer-to-peer call. So can the public relays, Google and Cloudflare, which help phones connect: they never see votes or questions.'),
      reactBar,
      layer,
    ),
  )
  document.title = 'Room · Ephemeral'

  /* ---------- Status ---------- */

  let rejoinTimer = 0
  function setStatus(s) {
    status = s
    statusBar.dataset.state = s
    statusText.textContent = STATUS[s]
    clearTimeout(rejoinTimer)
    rejoin.hidden = s !== 'missing' && s !== 'outdated' && s !== 'unreachable'
    if (s === 'away' || s === 'reconnecting') rejoinTimer = setTimeout(() => (rejoin.hidden = false), 10_000)
    renderCount()
    renderPoll()
    renderQuestions()
  }

  function renderCount() {
    const others = mesh.peers.size - (hostPeerId && mesh.peers.has(hostPeerId) ? 1 : 0)
    statusCount.textContent = status === 'live' ? `${others + 1} here` : ''
  }

  let missingTimer = setTimeout(() => status === 'connecting' && setStatus('missing'), HELLO_TIMEOUT_MS)

  /* ---------- Host messages ---------- */

  const helloAction = mesh.action('hello')
  const stateAction = mesh.action('state')
  const askAction = mesh.action('ask-id')

  // Peer IDs are only announced: anyone could take the presenter's. So every
  // peer gets a nonce, and only the presenter can sign it, with the
  // certificates of this very connection.
  const asked = new Map() // peerId -> nonce, good once
  const ask = id => {
    if (!asked.has(id)) asked.set(id, randomId(16))
    askAction.send(asked.get(id), id)
  }
  mesh.onJoin(id => {
    channelOf(mesh.connection(id)) // from here on, it cannot change
    ask(id)
  })
  mesh.onLeave(id => {
    asked.delete(id)
    pending.delete(id)
  })
  // A question can get lost: while nobody answered, ask again.
  setInterval(() => {
    if (!onHost()) for (const id of mesh.peers) ask(id)
  }, CHALLENGE_MS)

  // Do not blame the presenter while no relay could tell where they are.
  let lastUp = performance.now()
  let before = null // the status to go back to
  setInterval(() => {
    const up = mesh.relaysUp() !== false
    if (up) lastUp = performance.now()
    if (status === 'unreachable') {
      if (up) setStatus(before)
    } else if (status !== 'live' && status !== 'outdated' && performance.now() - lastUp > RELAY_GRACE_MS) {
      before = status === 'connecting' ? 'missing' : status
      setStatus('unreachable')
    }
  }, 1000)

  // Still the connection the presenter proved, not another one under their peer ID.
  const onHost = () => {
    if (!hostPeerId || !mesh.peers.has(hostPeerId)) return false
    return channelOf(mesh.connection(hostPeerId))?.theirs === hostKey
  }

  helloAction.on(async (msg, peerId) => {
    const channel = await provenChannel(mesh.connection(peerId))
    const v = await verifyHello(roomId, msg, { peerId, nonce: asked.get(peerId), channel })
    if (!v) {
      if (!verify && status !== 'outdated' && (await isOldHello(roomId, msg))) setStatus('outdated')
      return
    }
    asked.delete(peerId)
    // A verified hello makes this peer the host. Over a new connection, what
    // they said before may be over: start from what they say now.
    if (peerId !== hostPeerId || channel.theirs !== hostKey || v.session !== session) {
      lastSeq = -1
      state = null
    }
    hostPeerId = peerId
    hostKey = channel.theirs
    session = v.session
    verify = v.verify
    clearTimeout(missingTimer)
    const waiting = pending.get(peerId)
    pending.delete(peerId)
    if (waiting) await onState(waiting, peerId)
    if (onHost()) setStatus('live')
  })

  async function onState(data, peerId) {
    if (!validSigned(data)) return
    // Also under the presenter's peer ID, until this connection is proven.
    if (peerId !== hostPeerId || !onHost()) {
      pending.set(peerId, data)
      return
    }
    const s = validState(await verify(data))
    if (!s || s.session !== session || s.seq <= lastSeq || peerId !== hostPeerId || !onHost()) return
    lastSeq = s.seq
    state = s
    // A freshly opened poll pulls the audience to the poll tab.
    if (s.poll?.open && s.poll.id !== lastPollId && me.votes[s.poll.id] === undefined) setTab('poll')
    lastPollId = s.poll?.id ?? null
    const added = s.questions.map(q => q.id).filter(id => me.asked.includes(id) && !me.added.includes(id))
    if (added.length) {
      me.added.push(...added)
      save()
    }
    renderPoll()
    renderQuestions()
  }
  stateAction.on(onState)

  mesh.onJoin(renderCount)
  mesh.onLeave(id => {
    for (const l of Object.values(recv)) l.forget(id)
    if (id === hostPeerId) setStatus('away')
    else renderCount()
  })

  // Phones drop connections when the screen locks. On return, say so until
  // the presenter is reachable again.
  let hiddenAt = 0
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = performance.now()
      return
    }
    if (performance.now() - hiddenAt < 1500 || status !== 'live') return
    if (!hostPeerId || !mesh.peers.has(hostPeerId)) setStatus('reconnecting')
  })

  /* ---------- Sending ---------- */

  const send = Object.fromEntries(Object.entries(LIMITS).map(([k, [rate, burst]]) => [k, limiter(rate, burst)]))
  const recv = Object.fromEntries(Object.entries(LIMITS).map(([k, [rate, burst]]) => [k, limiter(rate, burst)]))
  // Null when it cannot be sent now, otherwise a promise: whether it left.
  const toHost = (name, data) => {
    if (!onHost() || !send[name]('self')) return null
    return mesh.action(name).send({ ...data, voter: me.voter }, hostPeerId)
  }

  const reactAction = mesh.action('react')
  function react(emoji) {
    if (!send.react('self')) return
    navigator.vibrate?.(10)
    floatEmoji(layer, emoji, { size: '2.5rem' })
    reactAction.send(emoji)
  }
  reactAction.on((emoji, peerId) => {
    if (isAllowed(REACTIONS, emoji) && recv.react(peerId)) floatEmoji(layer, emoji, { size: '2rem' })
  })

  /* ---------- Tabs ---------- */

  function setTab(t) {
    tab = t
    tabPoll.setAttribute('aria-selected', String(t === 'poll'))
    tabQ.setAttribute('aria-selected', String(t === 'questions'))
    tabPoll.tabIndex = t === 'poll' ? 0 : -1
    tabQ.tabIndex = t === 'questions' ? 0 : -1
    viewPoll.hidden = t !== 'poll'
    viewQ.hidden = t !== 'questions'
  }
  for (const [a, b] of [[tabPoll, tabQ], [tabQ, tabPoll]]) {
    a.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        b.click()
        b.focus()
      }
    })
  }

  /* ---------- Poll ---------- */

  let voteFailed = null // the poll a vote could not be sent for

  async function castVote(pollId, option) {
    const sent = toHost('vote', { pollId, option })
    if (!sent) return
    const was = { vote: me.votes[pollId], counted: me.counted[pollId] }
    const put = (key, value) => (value === undefined ? delete me[key][pollId] : (me[key][pollId] = value))
    voteFailed = null
    put('votes', option)
    if (was.counted !== option) put('counted', undefined)
    save()
    renderPoll()
    if (await sent) return
    if (me.votes[pollId] !== option || me.counted[pollId] === option) return
    voteFailed = pollId
    put('votes', was.vote)
    put('counted', was.counted)
    save()
    renderPoll()
  }

  // Only the presenter's screen knows what it counted. A page from before this
  // message never says so, and the vote then stays unconfirmed.
  mesh.action('counted').on((d, peerId) => {
    const v = validVote(d)
    if (!v || peerId !== hostPeerId || !onHost() || me.votes[v.pollId] !== v.option) return
    me.counted[v.pollId] = v.option
    save()
    renderPoll()
  })

  function renderPoll() {
    if (putOff(viewPoll, renderPoll)) return
    const poll = state?.poll
    if (!poll) {
      const [title, text] = status !== 'live' ? ['Waiting for the presenter.', 'Polls appear here once you are connected.']
        : state ? ['No poll right now.', 'When the presenter opens one, it shows up here.']
        : ['Waiting for the presenter’s screen.', 'What it shows appears here in a moment.']
      viewPoll.replaceChildren(h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, title), h('p', {}, text)))
      return
    }
    const mine = me.votes[poll.id]
    const voted = mine !== undefined
    const counted = voted && me.counted[poll.id] === mine
    const showResults = voted || !poll.open
    const total = state.tally.reduce((a, b) => a + b, 0)
    const canVote = poll.open && status === 'live'

    replaceKeepingFocus(viewPoll, [
      h('p', { class: 'poll-question' }, poll.question),
      h('ol', { class: 'options', 'data-results': String(showResults) },
        poll.options.map((label, i) => {
          const share = total ? state.tally[i] / total : 0
          return h('li', {},
            h('button', {
              class: 'option', type: 'button', 'data-key': `o-${poll.id}-${i}`,
              'aria-pressed': String(mine === i), disabled: !canVote,
              style: { '--share': share },
              onclick: () => castVote(poll.id, i),
            },
            h('span', { class: 'option-label' }, label, mine === i ? h('span', { class: 'tag option-mine' }, 'Your vote') : null),
            showResults ? h('span', { class: 'option-count num' }, `${Math.round(share * 100)}%`) : null),
          )
        })),
      h('p', { class: 'poll-meta' },
        !poll.open ? `Voting closed · ${total} ${total === 1 ? 'vote' : 'votes'}${voted && !counted ? ' · yours was not confirmed' : ''}`
          : voteFailed === poll.id ? 'Your last vote was not sent. Tap an option to try again.'
          : counted ? 'Vote counted. Tap another option to change it.'
          : voted ? 'Not confirmed by the presenter’s screen yet. Tap again to resend.'
          : 'Tap an option to vote.'),
    ])
  }

  /* ---------- Questions ---------- */

  const textarea = h('textarea', {
    class: 'input', id: 'ask-text', rows: 3, maxlength: MAX_TEXT, placeholder: 'Ask the presenter something',
  })
  const counter = h('span', { class: 'ask-counter num', 'aria-live': 'off' }, `0/${MAX_TEXT}`)
  const askNote = h('p', { class: 'ask-note', role: 'status' })
  const askBtn = h('button', { class: 'btn', type: 'submit' }, 'Ask')
  const askAgain = h('button', { class: 'chip-btn', type: 'button', hidden: true, onclick: sendAgain }, 'Send again')
  const askForm = h('form', { class: 'ask' },
    h('label', { class: 'visually-hidden', for: 'ask-text' }, 'Your question'),
    textarea,
    h('div', { class: 'ask-row' }, counter, askBtn),
    askNote,
    askAgain,
  )

  // What is typed outlives Rejoin and a tab that the phone unloads.
  const draftKey = `ephemeral-ask-${roomId}`
  const keepDraft = () => {
    try {
      if (textarea.value) sessionStorage.setItem(draftKey, textarea.value)
      else sessionStorage.removeItem(draftKey)
    } catch {}
  }
  const setText = text => {
    textarea.value = text
    counter.textContent = `${text.length}/${MAX_TEXT}`
  }
  try {
    setText(sessionStorage.getItem(draftKey) ?? '')
  } catch {}
  textarea.addEventListener('input', () => {
    setText(textarea.value)
    keepDraft()
    if (!unseen.size) askNote.textContent = ''
  })

  // Questions that left and are not on the presenter's screen yet: nothing else
  // tells that one got lost. The presenter keeps one of each ID.
  const unseen = new Map() // id -> text
  let unseenTimer = 0
  // Why the presenter's screen takes no other question from this phone, however often it is sent.
  function noRoom() {
    const qs = state?.questions ?? []
    if (qs.filter(q => me.asked.includes(q.id)).length >= MAX_PER_PEER) {
      return `Not added: you already have ${MAX_PER_PEER} questions in the list, the most one person can ask.`
    }
    return qs.length + (state?.more ?? 0) >= MAX_QUESTIONS ? 'Not added: the presenter’s list is full.' : ''
  }
  // A question the presenter hid left the list, but still counts. Only said about a question that
  // did not show up: after a reload that lost the room, the presenter takes ten again.
  function hiddenCount() {
    if (me.added.length < MAX_PER_PEER) return ''
    return `Not added: you already have ${MAX_PER_PEER} questions, the most one person can ask. Those the presenter hid count too.`
  }
  function watchUnseen() {
    clearTimeout(unseenTimer)
    askAgain.hidden = true
    unseenTimer = setTimeout(() => {
      if (!unseen.size || state?.more) return // it may be past the end of a full list
      const full = noRoom() || hiddenCount()
      if (full) unseen.clear()
      askNote.textContent = full || 'The presenter’s screen does not show your question yet.'
      askAgain.hidden = !!full
    }, UNSEEN_MS)
  }
  function sendAgain() {
    if (!onHost()) {
      askNote.textContent = 'Not connected to the presenter yet.'
      return
    }
    for (const [id, text] of unseen) toHost('ask', { id, text })
    askNote.textContent = 'Sent again.'
    watchUnseen()
  }

  askForm.addEventListener('submit', async e => {
    e.preventDefault()
    const text = textarea.value.trim()
    if (!text) return
    const full = noRoom()
    if (full) {
      askNote.textContent = full
      return
    }
    const id = randomId(6)
    const sent = toHost('ask', { id, text })
    if (!sent) {
      askNote.textContent = hostPeerId ? 'Slow down a little, then try again.' : 'Not connected to the presenter yet.'
      return
    }
    me.asked.push(id)
    save()
    setText('')
    askNote.textContent = 'Sending…'
    unseen.set(id, text)
    watchUnseen()
    if (await sent) {
      keepDraft()
      if (unseen.has(id)) askNote.textContent = 'Sent. It shows up below once the presenter’s screen has it.'
      return
    }
    unseen.delete(id)
    me.asked = me.asked.filter(x => x !== id)
    save()
    if (!textarea.value) setText(text)
    keepDraft()
    askNote.textContent = 'Not sent: the connection dropped. Try again.'
  })

  const qList = h('ol', { class: 'questions' })
  const qEmpty = h('p', { class: 'empty' }, 'No questions yet. Be the first.')
  const qMore = h('p', { class: 'ask-note' })
  viewQ.append(askForm, qEmpty, qList, qMore)

  // Upvotes on their way. The presenter's screen answers at once; without an
  // answer after that long, the phone offers to send the upvote again.
  const upvoting = new Map() // question id -> timer

  async function upvote(id) {
    const sent = toHost('upvote', { questionId: id })
    if (!sent) return
    const again = me.upvoted.includes(id)
    if (!again) me.upvoted.push(id)
    if (!me.unconfirmed.includes(id)) me.unconfirmed.push(id)
    save()
    clearTimeout(upvoting.get(id))
    upvoting.set(id, setTimeout(() => settle(id), UNSEEN_MS))
    renderQuestions()
    if (await sent) return
    if (!me.unconfirmed.includes(id)) return
    // The one from before may have arrived: it stays unconfirmed.
    if (!again) {
      me.upvoted = me.upvoted.filter(x => x !== id)
      unmark(id)
    }
    settle(id)
  }
  function settle(id) {
    clearTimeout(upvoting.get(id))
    upvoting.delete(id)
    renderQuestions()
  }
  function unmark(id) {
    me.unconfirmed = me.unconfirmed.filter(x => x !== id)
    save()
  }

  // A page from before this message never says so, and the upvote then stays unconfirmed.
  mesh.action('upvoted').on((d, peerId) => {
    const u = validUpvote(d)
    if (!u || peerId !== hostPeerId || !onHost() || !me.unconfirmed.includes(u.questionId)) return
    unmark(u.questionId)
    settle(u.questionId)
  })

  function renderQuestions() {
    if (putOff(qList, renderQuestions)) return
    const qs = state?.questions ?? []
    askBtn.disabled = status !== 'live'
    const open = qs.filter(q => !q.answered).length
    qBadge.textContent = open ? String(open) : ''
    qEmpty.hidden = !state || qs.length > 0
    const more = state?.more ?? 0
    qMore.textContent = more ? `${more} more ${more === 1 ? 'question is' : 'questions are'} only on the presenter’s screen: the list is full.` : ''
    if (qs.filter(q => unseen.delete(q.id)).length && !unseen.size) {
      askNote.textContent = ''
      askAgain.hidden = true
    }
    replaceKeepingFocus(qList, qs.map(q => {
      const sending = upvoting.has(q.id)
      const unsure = me.unconfirmed.includes(q.id) && !sending
      const up = me.upvoted.includes(q.id) && !unsure && !sending
      const mine = me.asked.includes(q.id)
      return h('li', { class: 'question', 'data-answered': String(q.answered) },
        h('p', { class: 'question-text' }, q.text),
        h('div', { class: 'question-meta' },
          mine ? h('span', { class: 'tag' }, 'Yours') : null,
          q.answered ? h('span', { class: 'tag tag-done' }, 'Answered') : null,
          unsure ? h('span', { class: 'tag' }, 'Upvote not confirmed. Tap again to resend.') : null),
        h('button', {
          class: 'upvote', type: 'button', 'data-key': `u-${q.id}`, 'aria-pressed': String(up),
          'aria-label': `${up ? 'Upvoted' : sending ? 'Sending your upvote' : 'Upvote'}, ${q.votes} ${q.votes === 1 ? 'vote' : 'votes'}`,
          disabled: up || sending || mine || status !== 'live',
          onclick: () => upvote(q.id),
        }, h('span', { html: icons.up }), h('span', { class: 'num' }, String(q.votes))),
      )
    }))
  }

  setTab('poll')
  setStatus('connecting')
}
