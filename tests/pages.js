// The room's real pages in Node, without a browser or a network: a small DOM,
// an IndexedDB and a Trystero stand-in. Each page() gets its own copy of the
// modules, so its own peer ID, as a tab does. Time moves only with advance().
import { registerHooks } from 'node:module'
import { mock } from 'node:test'
import { memoryStorage } from './helpers.js'

/* ---------- Modules: one graph per page, the network and the canvas replaced ---------- */

const pages = new Map()
const STUBS = {
  '/vendor/trystero.js': id => `export const { joinRoom, selfId, getRelaySockets } = globalThis.testPages.get('${id}')`,
  '/core/fog.js': () => 'export const createFog = () => ({ setPrint() {}, removePrint() {}, refresh() {} }); export const spotFor = () => null',
  '/core/float.js': () => 'export const floatEmoji = () => {}',
}
globalThis.testPages = pages
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context)
    const page = /[?&]page=(\w+)/.exec(context.parentURL ?? '')?.[1]
    if (!page || !resolved.url.startsWith('file:') || resolved.url.includes('?') || resolved.url.endsWith('/vendor/pqbox.js')) return resolved
    return { ...resolved, url: `${resolved.url}?page=${page}` }
  },
  load(url, context, next) {
    const [path, page] = url.split('?page=')
    const stub = page && Object.keys(STUBS).find(end => path.endsWith(end))
    return stub ? { format: 'module', source: STUBS[stub](page), shortCircuit: true } : next(url, context)
  },
})

/* ---------- Time ---------- */

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
let clock = 0
performance.now = () => clock
export const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r))
}
export async function advance(ms) {
  await settle()
  for (const end = clock + ms; clock < end;) {
    clock += 50
    mock.timers.tick(50)
    await settle()
  }
}

/* ---------- DOM, as much of it as the room uses ---------- */

class Node {
  parent = null
  remove() {
    this.parent?.childNodes.splice(this.parent.childNodes.indexOf(this), 1)
    this.parent = null
  }
}
class Text extends Node {
  constructor(text) {
    super()
    this.textContent = text
  }
}
class Element extends Node {
  childNodes = []
  attributes = new Map()
  listeners = {}
  style = { setProperty() {} }
  value = ''
  dataset = new Proxy(this.attributes, {
    get: (a, k) => a.get(`data-${k}`),
    set: (a, k, v) => a.set(`data-${k}`, String(v)) && true,
    deleteProperty: (a, k) => (a.delete(`data-${k}`), true),
  })
  constructor(tag) {
    super()
    this.tag = tag
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v))
  }
  get hidden() {
    return this.attributes.has('hidden')
  }
  set hidden(on) {
    on ? this.attributes.set('hidden', '') : this.attributes.delete('hidden')
  }
  get disabled() {
    return this.attributes.has('disabled')
  }
  set disabled(on) {
    on ? this.attributes.set('disabled', '') : this.attributes.delete('disabled')
  }
  set innerHTML(html) {
    this.replaceChildren()
    this.html = html
  }
  get textContent() {
    return this.childNodes.map(c => c.textContent).join('')
  }
  set textContent(text) {
    this.replaceChildren(text)
  }
  get lastChild() {
    return this.childNodes.at(-1) ?? null
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = n instanceof Node ? n : new Text(String(n))
      node.remove()
      node.parent = this
      this.childNodes.push(node)
    }
  }
  replaceChildren(...nodes) {
    for (const c of [...this.childNodes]) c.remove()
    this.append(...nodes)
  }
  contains(node) {
    for (let n = node; n; n = n.parent) if (n === this) return true
    return false
  }
  focus() {
    document.activeElement = this
  }
  select() {}
  addEventListener(type, f) {
    ;(this.listeners[type] ??= []).push(f)
  }
  dispatch(type) {
    for (const f of this.listeners[type] ?? []) f({ type, target: this, preventDefault() {} })
  }
  click() {
    if (!this.disabled) this.dispatch('click')
  }
  reset() {
    for (const e of this.all(() => true)) e.value = ''
  }
  get elements() {
    return new Proxy({}, { get: (_, name) => this.all(e => e.attributes.get('name') === name)[0] })
  }
  all(test) {
    return this.childNodes.flatMap(c => (c instanceof Element ? [...(test(c) ? [c] : []), ...c.all(test)] : []))
  }
  /** One `.class`, `#id` or `[attribute="value"]`. */
  querySelectorAll(selector) {
    const [, kind, name, value] = /^([.#[])([\w-]+)(?:="(.*)"\])?$/.exec(selector)
    if (kind === '.') return this.all(e => (e.className ?? '').split(' ').includes(name))
    if (kind === '#') return this.all(e => e.attributes.get('id') === name)
    return this.all(e => e.attributes.get(name) === value)
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

/* ---------- Browser globals ---------- */

/** Where each store fails: reads or writes, `times` times. Raising `closed` closes every open connection. */
export const disk = { stores: { keys: new Map(), rooms: new Map() }, failing: { get: 0, put: 0 }, closed: 0 }
const request = (op, run, tx) => {
  const req = {}
  setImmediate(() => {
    if (disk.failing[op] > 0) {
      disk.failing[op] -= 1
      tx.error = new Error(`the disk refused to ${op}`)
      return tx.onerror?.()
    }
    req.result = run()
    tx.oncomplete?.()
  })
  return req
}
const database = born => ({
  transaction(name) {
    if (born !== disk.closed) throw new DOMException('the connection is closing', 'InvalidStateError')
    const map = disk.stores[name]
    const tx = {
      objectStore: () => ({
        get: key => request('get', () => map.get(key), tx),
        // Structured clone happens at the call, not when it is written.
        put: (value, key) => ((value = structuredClone(value)), request('put', () => map.set(key, value), tx)),
        delete: key => request('put', () => map.delete(key), tx),
      }),
    }
    return tx
  },
})
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
define('Node', Node)
define('CSS', { escape: s => s })
define('document', Object.assign(new Element('#document'), { createElement: tag => new Element(tag), documentElement: new Element('html'), activeElement: null }))
define('addEventListener', () => {})
define('matchMedia', () => ({ matches: false }))
define('location', new URL('https://example.test/room/'))
define('localStorage', memoryStorage())
define('indexedDB', {
  open() {
    const req = { result: database(disk.closed) }
    setImmediate(() => req.onsuccess())
    return req
  },
})

/* ---------- Trystero, on a network that the test drives ---------- */

let certificates = 0
const newSdp = () => `a=fingerprint:sha-256 ${Array(32).fill((certificates++).toString(16).padStart(2, '0')).join(':')}\r\n`

function trystero(selfId) {
  const page = {
    selfId,
    links: new Map(), // peerId -> { page, pc }
    handlers: new Map(),
    waiting: [],
    sockets: { 'wss://relay.test': { readyState: 1 } },
    sent: [], // [action, data, target]
    /** What happens to an outgoing message: deliver (default), lose or reject. */
    fate: () => 'deliver',
    held: null, // while an array, incoming messages wait in it
    getRelaySockets: () => page.sockets,
    receive(name, data, from) {
      if (page.held) return page.held.push([name, data, from])
      const handler = page.handlers.get(name)
      if (handler) handler(structuredClone(data), { peerId: from })
      else page.waiting.push([name, data, from])
    },
    joinRoom() {
      page.room = {
        getPeers: () => Object.fromEntries([...page.links].map(([id, l]) => [id, l.pc])),
        leave: async () => {},
        makeAction: name => ({
          async send(data, options = {}) {
            page.sent.push([name, data, options.target])
            const fate = page.fate(name, data)
            if (fate === 'reject') throw new Error('data channel closed')
            for (const [id, link] of page.links) {
              if (fate !== 'deliver' || (options.target && options.target !== id)) continue
              setImmediate(() => link.page.links.get(selfId)?.pc === link.peer && link.page.receive(name, data, selfId))
            }
          },
          set onMessage(handler) {
            page.handlers.set(name, handler)
            for (const m of page.waiting.splice(0)) page.receive(...m)
          },
        }),
      }
      return page.room
    },
  }
  return page
}

/** A new tab. Its modules load from page.load('room/host.js'). */
export function newPage(peerId) {
  const id = `p${pages.size}`
  const page = trystero(peerId)
  page.app = new Element('div')
  page.load = path => import(new URL(`../${path}?page=${id}`, import.meta.url))
  page.$ = selector => page.app.querySelector(selector)
  page.$$ = selector => page.app.querySelectorAll(selector)
  pages.set(id, page)
  return page
}

/** Connects two pages with new certificates, as a new WebRTC connection has. */
export function connect(a, b) {
  const [sdpA, sdpB] = [newSdp(), newSdp()]
  const pcA = { localDescription: { sdp: sdpA }, remoteDescription: { sdp: sdpB } }
  const pcB = { localDescription: { sdp: sdpB }, remoteDescription: { sdp: sdpA } }
  a.links.set(b.selfId, { page: b, pc: pcA, peer: pcB })
  b.links.set(a.selfId, { page: a, pc: pcB, peer: pcA })
  a.room.onPeerJoin(b.selfId)
  b.room.onPeerJoin(a.selfId)
}

export function disconnect(a, b) {
  a.links.delete(b.selfId)
  b.links.delete(a.selfId)
  a.room.onPeerLeave(b.selfId)
  b.room.onPeerLeave(a.selfId)
}
