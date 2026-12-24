import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const site = 'https://ephemeral.maxgfr.fr/'

test('each page of the sitemap exists and names its own address', async () => {
  const urls = [...(await read('sitemap.xml')).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url)
  assert.ok(urls.includes(site))
  for (const url of urls) {
    const html = await read(`${url.slice(site.length)}index.html`)
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), `${url} has no canonical link of its own`)
  }
})

test('each page served names itself in a heading, before any script', async () => {
  for (const page of ['index.html', 'fr/index.html', 'room/index.html', 'move.html']) {
    assert.equal((await read(page)).match(/<h1[ >]/g)?.length, 1, `${page} has no single h1`)
  }
})

test('the glass and the French page name each other, and a room is not offered to search engines', async () => {
  const sitemap = await read('sitemap.xml')
  assert.ok(sitemap.includes(`<loc>${site}fr/</loc>`))
  assert.ok(!sitemap.includes('/room/'))
  for (const page of ['index.html', 'fr/index.html']) {
    const html = await read(page)
    for (const [lang, path] of [['en', ''], ['fr', 'fr/'], ['x-default', '']]) {
      assert.ok(html.includes(`<link rel="alternate" hreflang="${lang}" href="${site}${path}">`), `${page} does not name its ${lang} version`)
    }
  }
})
