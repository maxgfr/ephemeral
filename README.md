# Ephemeral

Run live polls, questions and reactions during a talk: people join from their phones by scanning a code. Live rooms for talks (reactions, polls, Q&A) and a one-line widget for static sites. No account, no backend: browsers connect peer to peer through [Trystero](https://github.com/dmotz/trystero) and public Nostr relays, and the whole thing is static files on GitHub Pages.

[![Demo: a speaker opens a live poll, the audience votes from their phones and sends questions](docs/demo.webp)](https://ephemeral.maxgfr.fr/)

- **Site:** https://ephemeral.maxgfr.fr/
- **Room:** https://ephemeral.maxgfr.fr/room/

## The room

For talks, classes and meetings.

1. Open [`/room/`](https://ephemeral.maxgfr.fr/room/) and click **Create a room**. You land on `…/room/#<roomId>`.
2. Put that screen on the projector. It shows a QR code, the link and the number of people in the room.
3. The audience scans the code and lands on the same URL. Their phones show a reaction bar, the current poll and the questions.

Everyone uses the same URL. The browser that holds the room's private key is the presenter; everyone else is audience. Reload the presenter tab and you get your role back, along with the polls and questions, which are saved in that browser's IndexedDB. The key pair is stored there as [pqbox](https://github.com/maxgfr/pqbox) bytes (see [Privacy](#privacy) for what that means). Every change is saved right away. If the browser refuses to store them (full or blocked storage), the presenter screen says a reload will lose the room; if it cannot read them back, the page says so and leaves them untouched. Closed the tab? [`/room/`](https://ephemeral.maxgfr.fr/room/) lists the last five rooms of this browser that hold a poll or a question, to go back to them or delete them. One tab presents a room at a time: a second one asks before it takes over.

On the presenter screen:

| Key | Action |
|---|---|
| `F` | Presentation mode: fullscreen, controls hidden |
| `Q` | Fold the QR code away once everyone is in |
| `T` | Switch light and dark |

Polls take two to four options; bars update live and the screen clears when you close voting. Questions are sorted by votes; you can mark them answered or hide them. The download button in the toolbar saves the session as CSV: every poll with its final counts, and the visible questions. The file is built in the presenter's browser.

A question that the presenter's screen still does not show after 8 seconds can be sent again, and is counted once. What is typed and not sent yet comes back after a reload.

A phone that reloads keeps its vote: it stores a random voter ID in `localStorage` and sends it along, so a second vote replaces the first instead of adding to it. It says "Vote counted" only once the presenter's screen answered that it was. If a phone loses the presenter for more than 10 seconds, typically after the screen locks on iOS, a **Rejoin** button appears.

## The widget

Paste one tag anywhere in your HTML:

```html
<script src="https://ephemeral.maxgfr.fr/widget/ephemeral.js" defer
  data-reactions="👏🔥❤️🤔"
  data-position="bottom-right"></script>
```

Readers then see how many people are on the page ("3 readers here", hidden when alone), can send emoji reactions that float by for everyone, and see a dot in the right margin for where each other reader is in the page.

| Attribute | Default | Meaning |
|---|---|---|
| `data-reactions` | `👏🔥❤️😂🤔🎉` | Up to 8 emoji. Separators and text are ignored. |
| `data-position` | `bottom-right` | `bottom-right`, `bottom-left`, `top-right` or `top-left`, to stay clear of a chat bubble. |
| `data-readers` | `true` | `false` turns off reading-position dots. |

Tags that still name the old address, `maxgfr.github.io/ephemeral`, keep working, except with `type="module"`: change those to the address above.

The landing page has a [snippet builder](https://ephemeral.maxgfr.fr/#embed).

How it behaves on your page:

- It works as a classic script or with `type="module"`, with or without `defer`. Including it twice is harmless.
- Everything renders inside one `<ephemeral-widget>` element with a Shadow DOM: your CSS and its CSS never meet. No globals. It adds no `<style>`, so a strict `style-src` does not strip it.
- Each page gets its own room, derived from `SHA-256(host + pathname)`. The query string and hash are ignored, so `?utm_source=…` doesn't split readers, and relays never see the URL in clear. This hash only names the room (anyone who knows a URL can compute it), so the widget computes it with the browser's WebCrypto and does not load pqbox.
- If the scripts can't load (corporate network, blocker), nothing is shown.
- Everything it runs comes from GitHub Pages (`Access-Control-Allow-Origin: *`), Trystero included: no third-party CDN, no fonts, no images. Its only other connections are to the [signaling relays and STUN servers](#third-parties) and to the other readers.
- On a busy page it stays light: past 30 readers, the extra browsers leave the mesh and just show "30+ readers here". Every browser sorts the same peer IDs, so they all agree on who steps out without talking about it.

## How it works

Browsers talk to each other directly over WebRTC. To find each other the first time they need signaling, and Trystero handles that through public Nostr relays. To learn the public address they can be reached at, they ask public STUN servers. Once connected, every message goes browser to browser.

### Third parties

There is no server of ours, but the room, the widget and the demo on the landing page contact these, in every visitor's browser:

| Who | What for | What they can see |
|---|---|---|
| GitHub Pages (`ephemeral.maxgfr.fr`) | the files of the site and of the widget | the IP address and the page request |
| Nostr relays: `schnorr.me`, `strfry.shock.network`, `nos.lol`, `purplerelay.com`, `relay.sigit.io` (`core/relays.js`) | introducing browsers to each other | the IP address, when it connects, a hash that names the room, and connection offers. The offers, which list IP addresses, are encrypted with a key derived from the room's name: a relay does not know the name of a room, but it can guess the one of a widget from the URL of its page |
| STUN servers: `stun.l.google.com`, `stun1.l.google.com`, `stun2.l.google.com` (Google) and `stun.cloudflare.com` (Cloudflare), the defaults of Trystero | telling a browser its public address | the IP address, and that it prepares a WebRTC connection |

None of them receives votes, questions, reactions or reading positions.

```
core/       shared by the room and the widget
  mesh.js       Trystero wrapper: presence, several listeners per event
  ids.js        hex, SHA-256 (widget room names), random IDs
  float.js      floating emoji (Web Animations, transform/opacity only, capped at 40)
  ratelimit.js  token bucket per peer, on send and on receive
  emoji.js      grapheme-aware emoji lists
  fog.js        the "wipe the glass" canvas
  tokens.css    design tokens
room/       the room app (identity on pqbox, storage, store, validation, export, presenter, audience)
widget/     ephemeral.js, the embeddable script
site/       landing page assets
vendor/     Trystero, qrcode-generator and pqbox, bundled and pinned (see scripts/vendor.sh)
scripts/    vendor.sh, and e2e/ for browser checks
tests/      node --test
```

All rooms use the Trystero app ID `ephemeral-v1`, with prefixed room names (`room-<id>`, `widget-<hash>`). In Trystero 0.25.4, a page that joins two different app IDs only reaches peers under the first one, so the project sticks to a single app ID.

### Room protocol

| Action | Direction | Payload |
|---|---|---|
| `ask-id` | everyone → new peer | a fresh nonce, 32 hex characters |
| `hello` | presenter → whoever asked | `{ pub, payload, sig }`, the payload being `{ v: 2, peerId, nonce, session, host, guest }` |
| `state` | presenter → everyone | `{ payload, sig }`, the payload being `{ session, seq, poll, tally, questions, more }` |
| `react` | everyone → everyone | an emoji from the allow-list |
| `vote` | audience → presenter | `{ pollId, option, voter }` |
| `counted` | presenter → who voted | `{ pollId, option }`, once that vote is in the tally |
| `ask` | audience → presenter | `{ id, text, voter }`, at most 200 characters |
| `upvote` | audience → presenter | `{ questionId, voter }` |
| `upvoted` | presenter → who upvoted | `{ questionId }`, once that upvote is in the count |

`voter` is optional. A connection is one participant: once a peer has voted, asked or upvoted, with or without a voter ID, the presenter refuses any other ID from it, and leaving the ID out changes nothing. A phone that reconnects sends the same ID and stays the same participant.

`counted`, `upvoted` and `more` are additions: pages from before them ignore all three. A phone on a new page, facing a presenter's page from before, shows its vote or its upvote as not confirmed, although it is counted.

A phone refuses a `state` payload over 64,000 characters. Past that, which takes about 200 long questions, the presenter sends the first questions of the list, and `more` is the number of those that only its own screen shows.

The widget uses `react` and `pos` (a scroll ratio in [0, 1], sent at most once a second and only after a change of more than 2%).

### Why nobody can fake a poll

The room's cryptography is [pqbox](https://github.com/maxgfr/pqbox), a post-quantum crypto toolkit, in its default suite `pqbox-max`. The presenter's browser generates a composite signing key pair, ML-DSA-87 (FIPS 204) + ECDSA P-384: a signature verifies only if both halves do, so forging one means breaking both, a quantum computer included. The room ID is the first 32 hex characters (128 bits) of `SHA3-256(public key)`, so the URL itself commits to the key.

- A peer ID is only what signaling announces, so it proves nothing. A phone sends every peer a fresh nonce, and the presenter answers with a signed `hello` naming that nonce, its peer ID, and the certificates (DTLS fingerprints) at both ends of the connection it was asked on (`host` and `guest`). The phone accepts it only if the key hashes to the room ID in the URL, the signature verifies, and all of these are what the phone itself sees. That peer becomes the presenter.
- So a `hello` played again has the wrong nonce, and one passed along by a participant in the middle has the wrong certificates, even under the presenter's peer ID.
- The certificates are read when the connection opens and cannot change after that. Where the browser tells which one the peer really showed (all but Firefox), it is compared too.
- `state` is accepted only from the presenter, over that same connection, only with a valid signature, only with the `session` named in `hello`, and only with a `seq` higher than the last one on that connection. A forged state is dropped, and so is an older one. Votes and questions are sent over that connection only.
- `session` is new each time the presenter's page loads: after a reload, a fresh `hello` starts the sequence over.
- Pages loaded before this version sign another `hello` (`{ peerId, t }`), which is not trusted. A phone that receives one says that the presenter's page is out of date; reloading it is enough, as the room, its key and its link do not change. The other way around, a phone still on the old page shows "Presenter not found" until it is reloaded.
- pqbox reads `pqbox-max` objects only: a key or signature of another suite, or a classical one, is refused.

A public key is 2,695 bytes and a signature 4,729, so a `hello` is about 15 KB of hex and a `state` carries about 9.5 KB of signature on top of its payload; Trystero splits them into chunks. pqbox runs as WebAssembly, embedded in `vendor/pqbox.js` (about 650 KB, 260 KB gzipped) and initialized synchronously on import: no `.wasm` file is fetched, so it works from any static host. The room page loads it only when a room opens; the widget never does.

The presenter is the only aggregator: one vote per participant (voter ID, or peer ID without one), re-broadcast at most every 300 ms.

Everything a peer sends is untrusted: types and sizes are checked, text is always rendered with `textContent`, reactions must be in the allow-list, and every action is rate limited per peer (reactions 4/s with a burst of 8, positions 1/s, votes, questions and upvotes 1/s with a burst of 3).

## Limits

These come with the approach. They are not bugs.

- **Group size.** Trystero builds a full mesh: every peer connects to every other. Thirty people means 435 connections, and each phone keeps 29 of them. Fine for a meetup, a class or a meeting, wrong for a 500-person conference.
- **Some connections fail.** Without a TURN server, symmetric NATs and some corporate, school and mobile networks block direct connections; expect around one person in ten to stay on "Connecting". `openRoom()` passes options through to Trystero, so `turnConfig` can be added, at the cost of a third-party server.
- **IP addresses are visible to peers.** WebRTC exposes each peer's IP address to the others in the room. Only a forced TURN relay (`iceTransportPolicy: 'relay'`) hides them, again with a server.
- **Public Nostr relays.** They are run by third parties and can be slow, saturated or gone. Trystero uses several at once; you can pin your own with `relayConfig: { urls: [...] }`. When none answers for 10 seconds, the presenter and the phones say so.
- **Nothing persists.** When everyone leaves, it is gone. On a quiet site the widget is almost always alone, and stays hidden.
- **Busy pages.** The widget caps its mesh at 30 readers, and the landing page's demo spreads visitors over 8 panes of at most 12 people each. A room has no cap: it is meant for a class or a meetup.
- **Votes and reactions can be gamed.** Anyone can open the console and send reactions, or clear their storage, reconnect and vote again. The voter ID only stops accidental double votes, and rate limits slow abuse down; neither stops it. A vote that matters needs authentication, so a server.
- **Phones in the background.** Mobile browsers, iOS Safari especially, drop connections when the screen locks. The audience screen shows "Reconnecting…" and Trystero renegotiates when the page comes back.
- **Secure context.** WebRTC and `crypto.subtle` (which Trystero uses) require HTTPS or `localhost`.

## Privacy

There is no server of ours, no cookie and no analytics. Room state lives in the presenter's browser; a phone in a room keeps its own votes and a random voter ID in `localStorage`, and the question being typed in `sessionStorage`; the widget stores nothing. But peers exchange IP addresses, and the [third parties](#third-parties) that connect them, Google and Cloudflare among them, see these too. An IP address is personal data under the GDPR: the room and the landing page say so, and if you put the widget on a professional site, tell your readers too. This is not legal advice; have it checked if it matters for you.

The room's signing key sits in the presenter's IndexedDB as pqbox bytes. Unlike a WebCrypto key, it cannot be made non-extractable: a script on the same origin could read it and speak for the room. So Ephemeral is served from a domain of its own. Its old address, `maxgfr.github.io`, serves every project of the account from one origin, and what a browser stored there stays there: [`/move.html`](https://ephemeral.maxgfr.fr/move.html) copies it.

## Development

No build step and nothing to install to run or test the site.

```bash
python3 -m http.server 8000   # then open http://localhost:8000/
node --test                   # unit tests (Node 22+)
```

`localhost` counts as a secure context, so WebRTC and `crypto.subtle` work. Two tabs make two peers; also try two different browsers. On a phone, don't use your machine's LAN IP over plain HTTP (`crypto.subtle` is unavailable there): use the GitHub Pages deployment or an HTTPS tunnel, and try 4G with Wi-Fi off, where NAT problems show up. `chrome://webrtc-internals` shows every connection and why it failed.

To test the widget from another origin locally, the server hosting `widget/` must send `Access-Control-Allow-Origin: *`, as GitHub Pages does.

`tests/room.test.js` runs the presenter's page and a phone against each other in Node, with a small DOM and a network that the test drives (`tests/pages.js`).

Browser checks live in `scripts/e2e`. `presenter.mjs` reloads the presenter, opens its room in a second tab, measures the pages on a 360-pixel phone, puts the widget on a page with hostile styles, cuts the presenter from the relays, and plays a participant who takes the presenter's peer ID and replays what it signed; it brings its own relay and reaches nothing outside the machine, so CI runs it. The others (two tabs, reactions, reading dots, the widget cap, a full room session with a reload, an attacker and the CSV export) use the real public relays, so they are not run in CI:

```bash
cd scripts/e2e && npm ci && npx playwright install chromium
npm run presenter                          # needs no server and no network
npm test                                   # against http://localhost:8000
BASE=https://ephemeral.maxgfr.fr npm test
npm run og                                 # regenerate site/og.png
```

Third-party code is bundled into `vendor/` by `scripts/vendor.sh` from the versions locked in `package-lock.json`; the build is reproducible, and the site itself never runs npm. `package.json` exists for that script and for Dependabot only. CI rebuilds `vendor/` and fails if it differs from what is committed, so after a manual dependency bump run `scripts/vendor.sh` and commit the result. File names carry no version (each file's banner and `vendor/LICENSES.md` do), so imports never change. Dependabot PRs need no manual step: `.github/workflows/dependabot-vendor.yml` rebuilds `vendor/` with a read-only token, tests it, commits it to the PR branch as a GitHub-signed commit, and runs CI on the new head.

## Ideas

Not built yet:

- Widget themes (`data-theme="auto|light|dark"`).
- Exporting room results as an image, next to the CSV.
- Co-presenters: the presenter signs a delegation for a second public key.
- Word cloud polls: short free answers aggregated by the presenter.
- A passive Trystero peer in a relay tab that keeps a room alive without announcing itself.

## Credits

[Trystero](https://github.com/dmotz/trystero) (MIT) for WebRTC and signaling, [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT) for the QR code, [pqbox](https://github.com/maxgfr/pqbox) (MIT) for post-quantum signatures and hashing (all bundled in `vendor/`, licenses in `vendor/LICENSES.md`), and [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (SIL Open Font License, see `core/fonts/OFL.txt`).

## License

[MIT](LICENSE)
