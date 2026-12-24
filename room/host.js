// Presenter screen. Built for a projector: very high contrast, large type,
// nothing important in small print. The presenter's browser aggregates every
// vote and question, signs a snapshot and broadcasts it.
import qrcode from '../vendor/qrcode-generator.js'
import { openRoom } from '../core/mesh.js'
import { floatEmoji } from '../core/float.js'
import { createFog, spotFor } from '../core/fog.js'
import { limiter } from '../core/ratelimit.js'
import { isAllowed } from '../core/emoji.js'
import { h, putOff, replaceKeepingFocus } from './dom.js'
import { icons } from './icons.js'
import { createStore } from './store.js'
import { csvFile, csvName } from './export.js'
import { validVote, validAsk, validUpvote, validPollDraft, MAX_TEXT, MAX_OPTION } from './validate.js'
import { verifyHello } from './identity.js'
import { channelOf, provenChannel } from './channel.js'
import { randomId } from '../core/ids.js'
import { roomName, REACTIONS, BROADCAST_MS, LIMITS, RELAY_GRACE_MS, joinUrl, isNonce } from './protocol.js'
import { loadRoom, saveRoom } from './saved.js'

const UNSAVED = 'This browser is not saving the room (storage full or blocked): a reload will lose the polls and questions.'
const TWIN = 'This room is also open as presenter in another tab. Close one of them.'

export async function startHost(app, roomId, host) {
  const store = createStore(await loadRoom(roomId))
  const mesh = openRoom(roomName(roomId))
  const url = joinUrl()
  const shortUrl = url.replace(/^https?:\/\//, '')

  /* ---------- Layout ---------- */

  const fogCanvas = h('canvas', { class: 'fog', 'aria-hidden': 'true' })
  const layer = h('div', { class: 'float-layer', 'aria-hidden': 'true' })
  const countNum = h('span', { class: 'count-num num' }, '0')
  const countLabel = h('span', { class: 'count-label' }, 'people here')
  const qrBox = h('div', { class: 'qr', role: 'img', 'aria-label': `QR code for ${shortUrl}` })
  const statusLine = h('p', { class: 'host-status', role: 'status' })

  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  qrBox.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true }) // generated locally

  const copyLink = h('button', {
    class: 'link-copy', type: 'button', title: 'Copy the link',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(url)
        copyLink.dataset.copied = ''
        copyNote.textContent = 'Link copied.'
        linkField.hidden = true
        setTimeout(() => {
          delete copyLink.dataset.copied
          copyNote.textContent = ''
        }, 1600)
      } catch {
        copyNote.textContent = 'The browser refused to copy. Copy the link from here:'
        linkField.hidden = false
        linkField.focus()
        linkField.select()
      }
    },
  },
  // Path and room code on separate lines, so the code never breaks mid-way.
  h('span', { class: 'link-text' }, h('span', {}, shortUrl.split('#')[0]), h('span', { class: 'link-code' }, `#${roomId}`)),
  h('span', { class: 'link-icon', html: icons.copy }))
  const copyNote = h('p', { class: 'link-note', role: 'status' })
  const linkField = h('input', { class: 'input', readonly: true, hidden: true, value: url, 'aria-label': 'Room link' })

  const toolButton = (label, icon, onclick, key) =>
    h('button', { class: 'tool', type: 'button', 'aria-label': label, title: key ? `${label} (${key})` : label, onclick, html: icons[icon] })

  const qrToggle = toolButton('Hide the QR code', 'qr', () => toggleQr(), 'Q')
  const themeToggle = toolButton('Switch light or dark', 'sun', () => toggleTheme(), 'T')
  const fsToggle = toolButton('Presentation mode', 'fullscreen', () => togglePresent(), 'F')
  const exportButton = toolButton('Download the results as CSV', 'download', () => exportResults())
  fsToggle.dataset.exit = ''

  const pollPanel = h('section', { class: 'panel panel-poll', 'aria-labelledby': 'poll-h' })
  const qPanel = h('section', { class: 'panel panel-questions', 'aria-labelledby': 'q-h' })

  const stage = h('div', { class: 'stage' },
    fogCanvas,
    h('header', { class: 'stage-bar' },
      h('a', { class: 'mark', href: '../', target: '_blank', rel: 'noopener' }, h('span', { class: 'mark-dot', 'aria-hidden': 'true' }), 'Ephemeral'),
      statusLine,
      h('div', { class: 'tools' }, exportButton, qrToggle, themeToggle, fsToggle,
        h('a', { class: 'tool tool-text', href: '#new', title: 'Start a new, empty room', onclick: leaveRoom }, 'New room')),
    ),
    h('aside', { class: 'join', 'aria-label': 'How to join' },
      h('p', { class: 'join-lead' }, 'Scan to join'),
      qrBox,
      copyLink,
      copyNote,
      linkField,
      h('p', { class: 'count', 'aria-live': 'polite' }, countNum, countLabel),
    ),
    pollPanel,
    qPanel,
    layer,
  )
  app.replaceChildren(stage)
  document.title = 'Presenting · Ephemeral'

  const fog = createFog(fogCanvas, { returnMs: 2400 })

  /* ---------- Broadcast ---------- */

  const stateAction = mesh.action('state')
  const helloAction = mesh.action('hello')
  const askAction = mesh.action('ask-id')
  const countedAction = mesh.action('counted')
  const upvotedAction = mesh.action('upvoted')
  // One per page load: states from an earlier load, however signed, are not of this one.
  const session = randomId(16)
  const asked = new Map() // peerId -> the nonce we sent them
  let lastSigned = null
  let timer = 0
  let dirty = false

  async function publish() {
    timer = 0
    dirty = false
    lastSigned = await host.sign({ session, ...store.snapshot() })
    stateAction.send(lastSigned)
  }

  // Say so when the room stops being saved, and stop saying so once it is again.
  let unsaved = false
  async function keep() {
    unsaved = !(await saveRoom(roomId, { ...store.toJSON(), savedAt: Date.now() }))
    renderStatus()
  }

  // One stray click must not end a talk: "New room" replaces this page.
  const hasContent = () => Boolean(store.poll || store.history().length || store.allQuestions().length)
  let leaving = false
  function leaveRoom(e) {
    if (!mesh.peers.size && !hasContent()) return
    leaving = confirm(unsaved
      ? 'Leave this room for a new one? Its polls and questions could not be saved: they will be lost.'
      : 'Leave this room for a new one? People here stop seeing it. Its polls and questions stay in this browser, at this same link.')
    if (!leaving) e.preventDefault()
  }
  addEventListener('beforeunload', e => {
    if (unsaved && !leaving && hasContent()) e.preventDefault()
  })

  // At most one state every BROADCAST_MS, so thirty people voting at once
  // don't turn into thirty broadcasts. Saving does not wait: the page may be
  // reloaded right away.
  function changed() {
    render()
    keep()
    dirty = true
    if (!timer) timer = setTimeout(publish, BROADCAST_MS)
  }

  mesh.onJoin(async id => {
    fog.setPrint(id, spotFor(id, { x0: 0.04, x1: 0.96, y0: 0.12, y1: 0.92, r: 0.035 }))
    renderCount()
    channelOf(mesh.connection(id)) // from here on, it cannot change
    asked.set(id, randomId(16))
    askAction.send(asked.get(id), id)
    if (!lastSigned || dirty) await publish()
    else stateAction.send(lastSigned, id)
  })

  mesh.onLeave(id => {
    fog.removePrint(id)
    for (const l of [...Object.values(limits), askLimit]) l.forget(id)
    asked.delete(id)
    store.forget(id)
    renderCount()
  })

  // Prove who we are to whoever asks, over the connection they asked on.
  const askLimit = limiter(1, 3)
  askAction.on(async (nonce, peerId) => {
    if (!isNonce(nonce) || !askLimit(peerId)) return
    const channel = await provenChannel(mesh.connection(peerId))
    if (!channel) return
    helloAction.send(await host.hello({ peerId: mesh.selfId, nonce, session, channel }), peerId)
  })

  // Another tab holding this room's key would confuse the audience.
  let twin = false
  helloAction.on(async (msg, peerId) => {
    const expected = { peerId, nonce: asked.get(peerId), channel: await provenChannel(mesh.connection(peerId)) }
    if (await verifyHello(roomId, msg, expected)) {
      twin = true
      renderStatus()
    }
  })

  /* ---------- Incoming ---------- */

  // Twice the burst phones allow themselves: a slow network delivers in a bunch
  // what they sent evenly, and nothing tells them that a message was dropped.
  const limits = Object.fromEntries(Object.entries(LIMITS).map(([k, [rate, burst]]) => [k, limiter(rate, burst * 2)]))

  mesh.action('react').on((emoji, peerId) => {
    if (isAllowed(REACTIONS, emoji) && limits.react(peerId)) {
      // Keep reactions off the QR code column so they never block a scan.
      floatEmoji(layer, emoji, { size: 'clamp(2.5rem, 4vw, 4.5rem)', x: 0.32 + Math.random() * 0.68 })
    }
  })
  mesh.action('vote').on((d, peerId) => {
    const v = validVote(d)
    const who = v && store.identify(peerId, v.voter)
    if (!who || !limits.vote(peerId)) return
    if (store.vote(who, v)) changed()
    // Also for a vote sent again: the first answer may have been lost.
    if (store.counted(who, v)) countedAction.send({ pollId: v.pollId, option: v.option }, peerId)
  })
  mesh.action('ask').on((d, peerId) => {
    const q = validAsk(d)
    const who = q && store.identify(peerId, q.voter)
    if (who && limits.ask(peerId) && store.ask(who, q)) changed()
  })
  mesh.action('upvote').on((d, peerId) => {
    const u = validUpvote(d)
    const who = u && store.identify(peerId, u.voter)
    if (!who || !limits.upvote(peerId)) return
    if (store.upvote(who, u)) changed()
    // As for a vote: also when it is sent again.
    if (store.upvoted(who, u)) upvotedAction.send({ questionId: u.questionId }, peerId)
  })

  /* ---------- Poll panel ---------- */

  const optionInput = i =>
    h('input', {
      class: 'input', name: `option${i}`, maxlength: MAX_OPTION, autocomplete: 'off',
      placeholder: i < 2 ? `Option ${i + 1}` : `Option ${i + 1} (optional)`, 'aria-label': `Option ${i + 1}`,
    })

  const pollForm = h('form', { class: 'poll-form', novalidate: true },
    h('label', { class: 'visually-hidden', for: 'poll-q' }, 'Poll question'),
    h('input', { class: 'input input-lg', id: 'poll-q', name: 'question', maxlength: MAX_TEXT, autocomplete: 'off', placeholder: 'Ask the room something' }),
    h('div', { class: 'poll-options' }, [0, 1, 2, 3].map(optionInput)),
    h('p', { class: 'form-error', role: 'alert' }),
    h('button', { class: 'btn', type: 'submit' }, 'Open the poll'),
  )
  pollForm.addEventListener('submit', e => {
    e.preventDefault()
    const f = pollForm.elements
    const draft = validPollDraft(f.question.value, [0, 1, 2, 3].map(i => f[`option${i}`].value))
    if (!draft) {
      pollForm.querySelector('.form-error').textContent = 'Write a question and at least two options.'
      return
    }
    pollForm.querySelector('.form-error').textContent = ''
    pollForm.reset()
    store.openPoll(draft.question, draft.options)
    changed()
  })

  let barsFor = null
  let actionsFor = null
  let bars = []
  const pollLive = h('div', { class: 'poll-live' })

  function buildPollLive(poll) {
    barsFor = poll.id
    actionsFor = null
    bars = poll.options.map(label => {
      const fill = h('span', { class: 'bar-fill' })
      const count = h('span', { class: 'bar-count num' })
      const row = h('li', { class: 'bar' },
        h('span', { class: 'bar-label' }, label), count, h('span', { class: 'bar-track', 'aria-hidden': 'true' }, fill))
      return { row, fill, count }
    })
    pollLive.replaceChildren(
      h('p', { class: 'poll-question' }, poll.question),
      h('ol', { class: 'bars' }, bars.map(b => b.row)),
      h('p', { class: 'poll-meta' }),
      h('div', { class: 'panel-actions' }),
    )
  }

  function renderPoll() {
    if (putOff(pollPanel, renderPoll)) return
    const poll = store.poll
    stage.dataset.reveal = poll && !poll.open ? 'true' : 'false'
    if (!poll) {
      barsFor = null
      // Only once: putting the form back in takes the focus from who is typing
      // in it, and this runs on every question that comes in.
      if (pollPanel.lastChild === pollForm) return
      const here = pollPanel.contains(document.activeElement)
      pollPanel.replaceChildren(h('h2', { id: 'poll-h', class: 'panel-title' }, 'Poll'), pollForm)
      if (here) pollForm.elements.question.focus()
      return
    }
    if (barsFor !== poll.id) buildPollLive(poll)
    const tally = store.tally()
    const total = tally.reduce((a, b) => a + b, 0)
    const max = Math.max(...tally)
    bars.forEach((b, i) => {
      const pct = total ? Math.round((tally[i] / total) * 100) : 0
      b.fill.style.transform = `scaleX(${total ? tally[i] / total : 0})`
      b.count.textContent = `${tally[i]} · ${pct}%`
      b.row.dataset.lead = String(total > 0 && tally[i] === max)
    })
    pollLive.querySelector('.poll-meta').textContent =
      `${total} ${total === 1 ? 'vote' : 'votes'}${poll.open ? ' · voting open' : ' · voting closed'}`
    if (actionsFor !== poll.open) {
      actionsFor = poll.open
      replaceKeepingFocus(pollLive.querySelector('.panel-actions'), [
        poll.open
          ? h('button', { class: 'btn', type: 'button', 'data-key': 'voting', onclick: () => (store.closePoll(), changed()) }, 'Close voting')
          : h('button', { class: 'btn btn-quiet', type: 'button', 'data-key': 'voting', onclick: () => (store.reopenPoll(), changed()) }, 'Reopen voting'),
        h('button', { class: 'btn btn-quiet', type: 'button', 'data-key': 'new-poll', onclick: () => (store.clearPoll(), changed()) }, 'New poll'),
      ])
    }
    if (pollPanel.lastChild !== pollLive) {
      pollPanel.replaceChildren(h('h2', { id: 'poll-h', class: 'panel-title' }, 'Poll'), pollLive)
    }
  }

  /* ---------- Questions panel ---------- */

  const qCount = h('span', { class: 'panel-count num' })
  const qList = h('ol', { class: 'questions' })
  const qEmpty = h('p', { class: 'empty' }, 'Questions from the audience land here, sorted by votes.')
  qPanel.append(h('h2', { id: 'q-h', class: 'panel-title' }, 'Questions ', qCount), qEmpty, qList)

  function renderQuestions() {
    if (putOff(qList, renderQuestions)) return
    const all = store.allQuestions()
    const visible = all.filter(q => !q.hidden)
    qCount.textContent = visible.length ? String(visible.length) : ''
    qEmpty.hidden = all.length > 0
    replaceKeepingFocus(qList, all.map(q =>
      h('li', { class: 'question', 'data-answered': String(q.answered), 'data-hidden': String(q.hidden) },
        h('span', { class: 'question-votes num', 'aria-label': `${q.votes} votes` }, h('span', { html: icons.up }), String(q.votes)),
        h('p', { class: 'question-text' }, q.text),
        h('div', { class: 'question-actions' },
          h('button', {
            class: 'chip-btn', type: 'button', 'data-key': `a-${q.id}`, 'aria-pressed': String(q.answered),
            onclick: () => (store.setAnswered(q.id, !q.answered), changed()),
            html: `${icons.check}<span>${q.answered ? 'Answered' : 'Mark answered'}</span>`,
          }),
          h('button', {
            class: 'chip-btn', type: 'button', 'data-key': `h-${q.id}`, 'aria-pressed': String(q.hidden),
            onclick: () => (store.setHidden(q.id, !q.hidden), changed()),
            html: q.hidden ? `${icons.show}<span>Show</span>` : `${icons.hide}<span>Hide</span>`,
          }),
        ),
      ),
    ))
  }

  /* ---------- Count, status, modes ---------- */

  function renderCount() {
    const n = mesh.peers.size
    countNum.textContent = String(n)
    countLabel.textContent = n === 1 ? 'person here' : 'people here'
    renderStatus()
  }

  // Null until a relay answered or RELAY_GRACE_MS went by, then whether one does.
  let reachable = null
  let lastUp = performance.now()
  setInterval(() => {
    const up = mesh.relaysUp()
    if (up !== false) lastUp = performance.now()
    const now = up !== false ? true : performance.now() - lastUp > RELAY_GRACE_MS ? false : reachable
    if (now === reachable) return
    reachable = now
    renderStatus()
  }, 1000)

  function renderStatus() {
    const n = mesh.peers.size
    const warning = twin ? TWIN : unsaved ? UNSAVED
      : reachable === false ? `No signaling relay answers, so nobody ${n ? 'else ' : ''}can join. Check the network, then reload.` : ''
    const text = warning || (n ? 'Live. Only this browser can run polls in this room.'
      : reachable ? 'Waiting for the first person to join.' : 'Reaching the signaling relays…')
    if (statusLine.textContent !== text) statusLine.textContent = text // a live region: only news
    if (warning) statusLine.dataset.tone = 'warn'
    else delete statusLine.dataset.tone
  }

  function render() {
    renderPoll()
    renderQuestions()
  }

  // Every finished poll, the current one, and the visible questions, as CSV
  // built here in the presenter's browser.
  function exportResults() {
    const current = store.poll ? [{ ...store.poll, tally: store.tally() }] : []
    const csv = csvFile({
      polls: [...store.history(), ...current],
      questions: store.allQuestions().filter(q => !q.hidden),
    })
    const a = h('a', {
      href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
      download: csvName(roomId),
    })
    a.click()
    // Not right away: a phone may ask first where to put the file.
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  }

  function toggleQr(force) {
    const hidden = force ?? stage.dataset.qr !== 'hidden'
    stage.dataset.qr = hidden ? 'hidden' : 'shown'
    qrToggle.setAttribute('aria-label', hidden ? 'Show the QR code' : 'Hide the QR code')
    qrToggle.setAttribute('aria-pressed', String(hidden))
  }

  function currentTheme() {
    return document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  }
  function toggleTheme() {
    const next = currentTheme() === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('ephemeral-theme', next)
    } catch {}
    themeToggle.innerHTML = next === 'light' ? icons.moon : icons.sun
    fog.refresh()
  }
  themeToggle.innerHTML = currentTheme() === 'light' ? icons.moon : icons.sun

  function setPresent(on) {
    stage.dataset.present = String(on)
    delete stage.dataset.windowed
    fsToggle.setAttribute('aria-pressed', String(on))
  }
  async function togglePresent() {
    const on = stage.dataset.present !== 'true'
    setPresent(on)
    if (!on) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      return
    }
    try {
      await document.documentElement.requestFullscreen()
    } catch {
      // No full screen (an iPhone), so no gesture leaves it: keep the button.
      if (stage.dataset.present === 'true') stage.dataset.windowed = ''
    }
  }
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) setPresent(false)
  })

  // A screen that sleeps ends the room. The browser drops this when the tab hides.
  const stayAwake = () => {
    if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {})
  }
  document.addEventListener('visibilitychange', stayAwake)
  stayAwake()

  addEventListener('keydown', e => {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
    const k = e.key.toLowerCase()
    if (k === 'f') togglePresent()
    else if (k === 'q') toggleQr()
    else if (k === 't') toggleTheme()
  })

  toggleQr(false)
  render()
  renderCount()
  publish()
  keep()
}
