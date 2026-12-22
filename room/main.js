// Single entry point. The URL is the same for everyone: #<roomId>. Holding
// the room's private key in this browser makes you the presenter; anyone
// else is audience.
import { h } from './dom.js'
import { icons } from './icons.js'

const app = document.getElementById('app')
const ROOM_ID = /^[0-9a-f]{32}$/

addEventListener('hashchange', () => location.reload())

function screen(title, body, actions) {
  const canvas = h('canvas', { class: 'fog', 'aria-hidden': 'true' })
  const gate = h('main', { class: 'gate' },
    canvas,
    h('a', { class: 'mark', href: '../' }, h('span', { class: 'mark-dot', 'aria-hidden': 'true' }), 'Ephemeral'),
    h('div', { class: 'gate-body' }, h('h1', {}, title), ...body.map(p => h('p', {}, p)), h('div', { class: 'gate-actions' }, actions)),
  )
  app.replaceChildren(gate)
  // The same glass as the landing page: wipe it with the pointer.
  import('../core/fog.js').then(({ createFog }) => {
    const fog = createFog(canvas)
    let last = null
    gate.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' && !e.buttons) return
      const r = gate.getBoundingClientRect()
      const p = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]
      fog.wipe(last ? [last, p] : [p])
      last = p
    })
    gate.addEventListener('pointerleave', () => (last = null))
  })
}

const createButton = label =>
  h('a', { class: 'btn', href: '#new', html: `${label} ${icons.arrow}` })

async function route() {
  const hash = location.hash.slice(1)

  // Trystero needs crypto.subtle and WebRTC, both secure-context only.
  if (!globalThis.crypto?.subtle || !globalThis.RTCPeerConnection) {
    return screen('This page needs a secure connection.', [
      'Rooms use your browser’s cryptography and WebRTC, which only work over HTTPS (or on localhost). Open the HTTPS address of this page instead.',
    ])
  }

  // pqbox (about 650 KB with its WebAssembly) loads only once a room needs it.
  const identity = () => import('./identity.js')

  if (hash === 'new') {
    const { createHost } = await identity()
    let roomId
    try {
      roomId = await createHost()
    } catch {
      history.replaceState(null, '', location.pathname)
      return screen('This browser could not keep the room’s key.', [
        'Storage for this site is full or blocked (a private window can do that), and without the key a reload would lose your room. Free some space or use a normal window, then try again.',
      ], [createButton('Try again')])
    }
    history.replaceState(null, '', `#${roomId}`)
    return route()
  }

  if (!hash) {
    return screen('Start a room for your talk.', [
      'Your screen shows a QR code. People join on their phones, send reactions, vote in your polls and ask questions. You stay the only one who can open a poll.',
      'Nothing is stored anywhere but this browser. Joining someone else’s room? Scan the code on their screen.',
    ], [createButton('Create a room'), h('a', { class: 'btn btn-quiet', href: '../' }, 'What is this?')])
  }

  if (!ROOM_ID.test(hash)) {
    return screen('This room link looks broken.', [
      'Room links end with a 32-character code. Check that the whole link was copied, or start a new room.',
    ], [createButton('Create a room')])
  }

  const { loadHost } = await identity()
  const host = await loadHost(hash).catch(() => null)
  if (host) {
    const { startHost } = await import('./host.js')
    await startHost(app, hash, host)
  } else {
    const { startAudience } = await import('./audience.js')
    startAudience(app, hash)
  }
}

route().catch(err => {
  console.error(err)
  if (err?.name === 'RoomUnreadable') {
    return screen('Your room could not be read.', [
      'This browser holds the polls and questions of this room, but did not give them back. Nothing was changed. Try again; if it keeps failing, restart the browser.',
    ], [h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again'), h('a', { class: 'btn btn-quiet', href: '#new' }, 'Create another room')])
  }
  screen('The room could not start.', [
    'A script failed to load. Reload the page; if it keeps failing, a network filter or a browser extension may be blocking it.',
  ], [h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again')])
})
