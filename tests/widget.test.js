import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const code = await readFile(new URL('../widget/ephemeral.js', import.meta.url), 'utf8')
const READY = 'data-ephemeral-ready'

/** A page with some widget tags. run(i) executes one; the count is how many widgets began to start. */
function page(tags, widgets = 0) {
  const scripts = Array.from({ length: tags }, () => ({ src: 'https://a.test/widget/ephemeral.js', dataset: {} }))
  let started = 0
  const document = {
    currentScript: null,
    querySelector(selector) {
      const ready = scripts.find(s => s.dataset.ephemeralReady)
      const fresh = scripts.find(s => !s.dataset.ephemeralReady)
      if (selector.includes(`:not([${READY}])`)) return fresh ?? null
      return ready ?? (selector.includes('ephemeral-widget') && widgets ? {} : null)
    },
  }
  // import() has nowhere to load from here: the widget says that it gives up.
  const console = { debug: () => started++ }
  return async (i, type = 'classic') => {
    document.currentScript = type === 'module' ? null : scripts[i]
    runInNewContext(code, { document, console, URL })
    for (let n = 0; n < 5; n++) await new Promise(r => setImmediate(r))
    return started
  }
}

test('two tags, one widget', async () => {
  for (const type of ['classic', 'module']) {
    const run = page(2)
    assert.equal(await run(0, type), 1)
    assert.equal(await run(1, type), 1)
    assert.equal(await run(0, type), 1)
  }
})

test('a widget already on the page is enough', async () => {
  assert.equal(await page(1, 1)(0), 0)
})

test('a tag that names the old address loads the rest from the new one', () => {
  const loaded = []
  class RecordedURL extends URL {
    constructor(...args) {
      super(...args)
      loaded.push(this.href)
    }
  }
  const run = src => {
    loaded.length = 0
    const document = { currentScript: { src, dataset: {} }, querySelector: () => null }
    runInNewContext(code, { document, console: { debug() {} }, URL: RecordedURL })
    return loaded[0]
  }
  assert.equal(run('https://maxgfr.github.io/ephemeral/widget/ephemeral.js'), 'https://ephemeral.maxgfr.fr/core/mesh.js')
  assert.equal(run('https://a.test/widget/ephemeral.js'), 'https://a.test/core/mesh.js')
})
