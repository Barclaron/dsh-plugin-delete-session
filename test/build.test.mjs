import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { buildClientBundle } from '../scripts/build-client.mjs'

test('the shipped client bundle is rebuilt from the modular client source', async () => {
  const built = await buildClientBundle()
  const shipped = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(shipped, built, 'run `node scripts/build-client.mjs` after editing src/client')
})
