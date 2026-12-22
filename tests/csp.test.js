import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const html = await readFile(new URL('../room/index.html', import.meta.url), 'utf8')
const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1]

test('the room, which holds the signing key, runs only its own scripts', () => {
  assert.ok(policy, 'no Content-Security-Policy')
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'), 'the policy comes too late')
  const scripts = policy.split(';').find(d => d.trim().startsWith('script-src')) ?? ''
  assert.doesNotMatch(scripts, /unsafe-inline|'unsafe-eval'|https?:|\*/)
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    const hash = createHash('sha256').update(code).digest('base64')
    assert.ok(scripts.includes(`'sha256-${hash}'`), `script-src lacks 'sha256-${hash}'`)
  }
})
