// The presenter's connection, in real browsers, with nothing on the network: a relay inside this
// script, and no name but localhost resolves. Unlike e2e.mjs it depends on nobody, so CI runs it.
//
//   cd scripts/e2e && npm ci && npx playwright install chromium && node presenter.mjs
//
// BROWSER_BIN picks another browser binary.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../..', import.meta.url))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' }
const server = createServer(async (req, res) => {
  let path = normalize(new URL(req.url, 'http://localhost').pathname)
  if (path.endsWith('/')) path += 'index.html'
  try {
    const body = await readFile(join(root, path))
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise(r => server.listen(0, 'localhost', r))
const BASE = `http://localhost:${server.address().port}`

const browser = await chromium.launch({
  ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}),
  args: [
    '--use-mock-keychain', '--password-store=basic',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.local',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
})

/* ---------- A Nostr relay, just enough of one ---------- */
const subs = new Set()
const matches = (f, e) =>
  (!f.kinds || f.kinds.includes(e.kind)) && (!f.since || e.created_at >= f.since) &&
  Object.entries(f).every(([k, v]) => k[0] !== '#' || e.tags.some(t => t[0] === k[1] && v.includes(t[1])))
function relay(ws) {
  const say = (...m) => ws.send(JSON.stringify(m))
  ws.onMessage(raw => {
    const [type, a, ...rest] = JSON.parse(raw)
    if (type === 'REQ') {
      subs.add({ ws, id: a, filters: rest, url: ws.url() })
      say('EOSE', a)
    } else if (type === 'CLOSE') {
      for (const s of subs) if (s.ws === ws && s.id === a) subs.delete(s)
    } else if (type === 'EVENT') {
      say('OK', a.id, true, '')
      for (const s of subs) {
        if (s.url !== ws.url() || !s.filters.some(f => matches(f, a))) continue
        try {
          s.ws.send(JSON.stringify(['EVENT', s.id, a]))
        } catch {
          subs.delete(s)
        }
      }
    }
  })
}

let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed++
}

/** A page of its own profile; `patch` rewrites a file it loads, like a modified client. */
async function page(patch, options) {
  const ctx = await browser.newContext(options)
  await ctx.routeWebSocket(/^wss:/, relay)
  if (patch) {
    await ctx.route(`**${patch.path}`, async route => {
      const body = patch.edit(await readFile(join(root, patch.path), 'utf8'))
      await route.fulfill({ contentType: 'text/javascript', body })
    })
  }
  const p = await ctx.newPage()
  p.on('pageerror', e => check('no page error', false, e.message))
  p.on('console', m => m.type() === 'error' && console.log(`  console: ${m.text()}`))
  p.on('console', m => /Content Security Policy/.test(m.text()) && check('no policy violation', false, m.text()))
  return p
}
const isLive = p => p.waitForFunction(() => document.querySelector('.status')?.dataset.state === 'live', null, { timeout: 30_000 }).then(() => true, () => false)
const statusOf = p => p.$eval('.status', e => e.dataset.state)

/** Trystero with a chosen peer ID: signaling takes everyone at their word. */
const withPeerId = id => ({
  path: '/vendor/trystero.js',
  edit(src) {
    const [, name] = /as joinRoom,\s*(\w+) as selfId/.exec(src)
    const out = src.replace(new RegExp(`([,; ])${name}=(?!=)[^,;]+`), (_, a) => `${a}${name}=${JSON.stringify(id)}`)
    if (out === src) throw new Error('trystero changed: update withPeerId')
    return out
  },
})

try {
  /* ---------- The room works ---------- */
  const host = await page()
  await host.goto(`${BASE}/room/#new`)
  await host.waitForFunction(() => /^#[0-9a-f]{32}$/.test(location.hash) && document.querySelector('.stage'))
  const url = host.url()
  const roomId = new URL(url).hash.slice(1)
  const phone = await page()
  await phone.goto(url)
  check('a phone recognizes the presenter', await isLive(phone))
  await host.fill('#poll-q', 'Ready?')
  await host.fill('input[name=option0]', 'Yes')
  await host.fill('input[name=option1]', 'No')
  await host.click('.poll-form button[type=submit]')
  await phone.click('.option >> nth=0')
  const counted = n => host.waitForFunction(x => document.querySelectorAll('.bar-count')[0]?.textContent.startsWith(`${x} `), n, { timeout: 10_000 }).then(() => true, () => false)
  check('its vote is counted', await counted(1))

  /* ---------- A participant collects what the presenter signs ---------- */
  const spy = await page()
  await spy.goto(`${BASE}/index.html`)
  const got = await spy.evaluate(async id => {
    const { openRoom } = await import('/core/mesh.js')
    const m = openRoom(`room-${id}`)
    const out = {}
    m.action('hello').on((d, from) => Object.assign(out, { hello: d, from }))
    m.action('state').on(d => (out.state ??= d))
    const ask = p => m.action('ask-id').send('0123456789abcdef'.repeat(2), p)
    m.onJoin(ask)
    for (let i = 0; i < 100 && !(out.hello && out.state); i++) await new Promise(r => setTimeout(r, 200))
    return out
  }, roomId)
  check('the presenter answers whoever asks', JSON.parse(got.hello?.payload ?? '{}').peerId === got.from)

  const says = (p, selector, text, timeout = 30_000) =>
    p.waitForFunction(([s, t]) => document.querySelector(s)?.textContent.includes(t), [selector, text], { timeout }).then(() => true, () => false)
  check('the phone says that its vote is counted', await says(phone, '.poll-meta', 'Vote counted', 10_000))

  /* ---------- The presenter reloads: same room, new session ---------- */
  // Right after a change: it must be on disk already.
  await host.click('text=New poll')
  await host.fill('#poll-q', 'Still there?')
  await host.fill('input[name=option0]', 'Yes')
  await host.fill('input[name=option1]', 'No')
  await host.evaluate(() => {
    document.querySelector('.poll-form button[type=submit]').click()
    location.reload()
  })
  check('a change survives an immediate reload', await says(host, '.poll-question', 'Still there?'))
  // What the phone shows from here on can only come from the reloaded page.
  check('a phone finds the presenter again after a reload', await says(phone, '.poll-question', 'Still there?') && await isLive(phone))
  await phone.click('.option >> nth=0', { timeout: 10_000 }).catch(e => check('it can vote again', false, e.message))
  check('its vote reaches the reloaded page', await counted(1))
  check('which says so', await says(phone, '.poll-meta', 'Vote counted', 10_000))
  await spy.context().close()
  await phone.context().close()

  /* ---------- They come back under the presenter's peer ID ---------- */
  await host.context().close()
  const mallory = await page(withPeerId(got.from))
  await mallory.goto(`${BASE}/index.html`)
  await mallory.evaluate(async ({ id, got }) => {
    const { openRoom } = await import('/core/mesh.js')
    const m = openRoom(`room-${id}`)
    window.seen = { peers: 0, asked: 0, votes: [] }
    for (const a of ['vote', 'ask', 'upvote']) m.action(a).on(d => window.seen.votes.push(d))
    const play = p => {
      m.action('hello').send(got.hello, p)
      m.action('state').send(got.state, p)
    }
    m.onJoin(p => {
      window.seen.peers++
      play(p)
    })
    m.action('ask-id').on((n, p) => {
      window.seen.asked++
      play(p)
    })
  }, { id: roomId, got })
  const victim = await page()
  await victim.goto(url)
  await mallory.waitForFunction(() => window.seen.peers > 0, null, { timeout: 30_000 })
  await victim.waitForTimeout(3000)
  check('a phone asks them for proof', (await mallory.evaluate(() => window.seen.asked)) > 0)
  check('their replay of its greeting is refused', (await statusOf(victim)) !== 'live', await statusOf(victim))
  check('so is what it signed before', (await victim.$('.option')) === null)
  await victim.click('.option >> nth=0', { timeout: 1000 }).catch(() => {}) // as anyone would, if fooled
  await victim.waitForTimeout(1000)
  check('nothing is sent to them', (await mallory.evaluate(() => window.seen.votes.length)) === 0)
  await mallory.context().close()
  await victim.context().close()

  /* ---------- A small phone, a link that a chat app altered ---------- */
  const PHONE = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }
  // Against 360, not innerWidth: a page too wide makes that one grow with it.
  const rightEdge = p => p.evaluate(() => Math.max(document.documentElement.scrollWidth,
    ...[...document.querySelectorAll('body *')].filter(e => !e.closest('.float-layer, .visually-hidden, svg')).map(e => Math.floor(e.getBoundingClientRect().right))))
  const desk = await page(null, PHONE)
  await desk.goto(`${BASE}/`)
  const home = await desk.evaluate(() => document.documentElement.scrollWidth)
  check('the home page fits a small phone', home <= 360, String(home))
  await desk.goto(`${BASE}/room/`)
  await desk.waitForSelector('.gate h1')
  check('the first screen fits a small phone', (await rightEdge(desk)) <= 360, String(await rightEdge(desk)))
  await desk.goto(`${BASE}/room/#new`)
  await desk.waitForFunction(() => /^#[0-9a-f]{32}$/.test(location.hash) && document.querySelector('.stage'))
  const deskUrl = desk.url()
  const deskId = new URL(deskUrl).hash.slice(1)
  const guest = await page(null, PHONE)
  await guest.goto(`${BASE}/room/#${deskId.toUpperCase()}%E2%80%8B.`)
  check('a link with something glued to it opens the room', await isLive(guest))
  check('and is cleaned', guest.url() === deskUrl, guest.url())

  await desk.click('#poll-q')
  await desk.keyboard.type('Fast or ')
  await guest.click('#tab-q')
  await guest.fill('#ask-text', `Can you zoom in? ${'W'.repeat(80)}`)
  await guest.click('.ask button[type=submit]')
  await desk.waitForSelector('.stage .question', { timeout: 10_000 })
  await desk.keyboard.type('quite fast?')
  check('a question that comes in leaves the presenter typing', (await desk.inputValue('#poll-q')) === 'Fast or quite fast?', await desk.inputValue('#poll-q'))
  await desk.fill('#poll-q', 'W'.repeat(80))
  await desk.fill('input[name=option0]', 'W'.repeat(50))
  await desk.fill('input[name=option1]', 'No')
  await desk.click('.poll-form button[type=submit]')
  await guest.click('#tab-poll')
  await guest.click('.option >> nth=0', { timeout: 10_000 })
  await says(guest, '.poll-meta', 'Vote counted', 10_000)
  check('the presenter’s screen fits a small phone', (await rightEdge(desk)) <= 360, String(await rightEdge(desk)))
  check('so does the room', (await rightEdge(guest)) <= 360, String(await rightEdge(guest)))
  await guest.context().close()

  /* ---------- Two tabs of one presenter ---------- */
  const twin = await desk.context().newPage()
  await twin.goto(deskUrl)
  check('a second tab does not present the same room', await says(twin, 'h1', 'in another tab'))
  check('the first one goes on', (await desk.$('.stage')) !== null)
  await twin.click('.gate-actions .btn')
  check('unless asked to, with all there is in it', await says(twin, '.question-text', 'Can you zoom in?'))
  check('and then the first one stops', await says(desk, 'h1', 'in another tab'))

  /* ---------- The tab is closed, and with it the link ---------- */
  await twin.close()
  await desk.goto(`${BASE}/room/`)
  check('a closed room is listed', await says(desk, '.rooms a', 'W'.repeat(80), 10_000))
  check('its list fits a small phone', (await rightEdge(desk)) <= 360, String(await rightEdge(desk)))
  await desk.click('.rooms a')
  check('and opens again', await says(desk, '.poll-question', 'W'.repeat(80)))
  await desk.goto(`${BASE}/room/`)
  desk.on('dialog', d => d.accept())
  await desk.click('.rooms .chip-btn')
  check('it can be deleted', await says(desk, '.rooms [role=status]', 'Room deleted.', 10_000))
  await desk.reload()
  await desk.waitForSelector('.gate h1')
  check('for good', (await desk.$('.rooms')) === null)
  await desk.context().close()

  /* ---------- The widget on a page whose styles and policy are not made for it ---------- */
  const reader = async () => {
    const p = await page(null, PHONE)
    await p.route('**/article.html', route => route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "style-src 'nonce-article'" },
      body: `<!doctype html><meta name="viewport" content="width=device-width"><title>Article</title>
        <style nonce="article">
          body { display: grid; gap: 40px; margin: 0; }
          body > * { display: block; position: relative; z-index: 1; opacity: 0.2; width: 100%; padding: 30px; transform: translateX(60px); }
        </style>
        <script src="/widget/ephemeral.js" defer></script>`,
    }))
    await p.goto(`${BASE}/article.html`)
    return p
  }
  const [reading, other] = [await reader(), await reader()]
  const met = await reading.waitForFunction(() => document.querySelector('ephemeral-widget')?.shadowRoot.querySelector('.count').hidden === false, null, { timeout: 30_000 }).then(() => true, () => false)
  check('two readers of a page see each other', met)
  await reading.click('.toggle')
  const seen = await reading.evaluate(() => {
    const host = document.querySelector('ephemeral-widget')
    const boxes = [...host.shadowRoot.querySelectorAll('.pill, .tray button')].map(e => e.getBoundingClientRect())
    const last = boxes.at(-1)
    return {
      left: Math.min(...boxes.map(b => b.left)),
      right: Math.max(...boxes.map(b => b.right)),
      bottom: Math.max(...boxes.map(b => b.bottom)),
      opacity: getComputedStyle(host).opacity,
      reachable: document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2) === host,
      round: getComputedStyle(host.shadowRoot.querySelector('.toggle')).borderRadius,
    }
  })
  check('the widget keeps its styles, its corner and its place on the screen',
    seen.left >= 0 && seen.right <= 344 && seen.bottom <= 724 && seen.opacity === '1' && seen.reachable && seen.round === '999px', JSON.stringify(seen))
  await reading.context().close()
  await other.context().close()

  /* ---------- No relay answers ---------- */
  const lone = await browser.newContext()
  await lone.routeWebSocket(/^wss:/, ws => ws.close())
  const cut = await lone.newPage()
  await cut.goto(`${BASE}/room/#new`)
  check('the presenter hears that no relay answers', await says(cut, '.host-status', 'No signaling relay answers'))
  await lone.close()

  /* ---------- A presenter page from before the challenge ---------- */
  const old = await page({
    path: '/room/host.js',
    // `void`: the line before has no semicolon, so a bare `(` would call its value.
    edit: src => [
      ['askAction.send(asked.get(id), id)', 'helloAction.send({ pub: host.pub, ...(await host.sign({ peerId: mesh.selfId, t: Date.now() })) }, id)'],
      ['askAction.on(async', 'void (() => {})(async'],
    ].reduce((s, [from, to]) => {
      if (!s.includes(from)) throw new Error(`room/host.js changed: no "${from}"`)
      return s.replace(from, to)
    }, src),
  })
  await old.goto(`${BASE}/room/#new`)
  await old.waitForFunction(() => /^#[0-9a-f]{32}$/.test(location.hash) && document.querySelector('.stage'))
  const late = await page()
  await late.goto(old.url())
  await late.waitForFunction(() => document.querySelector('.status')?.dataset.state === 'outdated', null, { timeout: 30_000 }).catch(() => {})
  check('an outdated presenter page is told apart, not trusted', (await statusOf(late)) === 'outdated', await statusOf(late))
} catch (e) {
  check('ran to the end', false, e.message)
} finally {
  await browser.close()
  server.close()
}
process.exit(failed ? 1 : 0)
