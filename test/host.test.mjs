import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'

import { DELETE_SESSION_PATH, apply } from '../lib/host/index.js'

const SESSION_ID = 'session-11111111-2222-3333-4444-555555555555'
const CHILD_ID = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const SIBLING_ID = 'session-ffffffff-0000-1111-2222-333333333333'

let home
let route
let warnings
let state

function resetState(options = {}) {
  state = {
    calls: [],
    deletedIds: options.deletedIds ?? null,
    error: options.error ?? null,
  }
  warnings = []
  route = undefined
}

function platformError(name, extra = {}) {
  const error = new Error(name)
  error.name = name
  Object.assign(error, extra)
  return error
}

function fakeContext({ registry = true } = {}) {
  return {
    get(name) {
      if (name === 'connection') {
        return {
          fetch: {
            register(spec) {
              route = spec
              return () => {}
            },
          },
        }
      }
      if (name === 'workspaceRegistry') {
        if (registry === false) return undefined
        if (registry !== true) return registry
        return {
          deleteSession: async (sessionId) => {
            state.calls.push(sessionId)
            if (state.error !== null) throw state.error
            return [...(state.deletedIds ?? [sessionId])]
          },
          // These paths must not run on the cold-session platform transaction.
          archiveSession: async () => { throw new Error('archive path must not run on the cold path') },
          unpinSession: async () => { throw new Error('unpin path must not run on the cold path') },
          unarchiveSession: async () => { throw new Error('unarchive path must not run on the cold path') },
        }
      }
      if (name === 'sessions' || name === 'agents' || name === 'sessionController') {
        throw new Error(`cold path must not query the attached-session service: ${name}`)
      }
      return undefined
    },
    logger: { warn(message) { warnings.push(message) } },
  }
}

async function seedCache(sessionId) {
  const directory = join(home, 'storages', 'session_projcache', 'sessions')
  await mkdir(directory, { recursive: true })
  const file = join(directory, `${sessionId}.json`)
  await writeFile(file, '{}')
  return file
}

async function post(body) {
  return route.fetch(new Request(`http://127.0.0.1${DELETE_SESSION_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-delete-session-home-'))
  process.env['DSH_HOME'] = home
})

after(async () => {
  delete process.env['DSH_HOME']
  await rm(home, { recursive: true, force: true })
})

test('registers exactly one buffered POST route under /api', () => {
  resetState()
  apply(fakeContext())
  assert.equal(route.path, '/api/session.delete')
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
})

test('delegates deletion to the Workspace registry transaction and clears the deleted Sessions\' caches', async () => {
  resetState({ deletedIds: [SESSION_ID, CHILD_ID] })
  apply(fakeContext())
  const rootCache = await seedCache(SESSION_ID)
  const childCache = await seedCache(CHILD_ID)
  const siblingCache = await seedCache(SIBLING_ID)

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    deleted: true,
    sessionId: SESSION_ID,
    deletedSessionIds: [SESSION_ID, CHILD_ID],
    projectionCacheRemoved: 2,
    strategy: 'platform',
  })
  assert.deepEqual(state.calls, [SESSION_ID], 'the platform deleteSession is called exactly once')
  await assert.rejects(stat(rootCache), 'the root cache entry is gone')
  await assert.rejects(stat(childCache), 'the deleted descendant cache entry is gone')
  assert.ok((await stat(siblingCache)).isFile(), 'unrelated cache entries survive')
  assert.deepEqual(warnings, [])
})

test('maps every platform deletion refusal to a stable HTTP response', async (t) => {
  const cases = [
    {
      name: 'WorkspaceUnknownSessionError',
      status: 404,
      code: 'session-not-found',
      message: /未找到会话/,
    },
    {
      name: 'WorkspaceSessionDeleteOriginError',
      status: 409,
      code: 'session-delete-origin',
      message: /子代理会话/,
    },
    {
      name: 'WorkspaceSessionDeleteUnsupportedError',
      status: 501,
      code: 'session-delete-unsupported',
      message: /不支持永久删除/,
    },
    {
      name: 'WorkspaceSessionReleaseTimeoutError',
      status: 409,
      code: 'session-release-timeout',
      message: /稍后重试/,
      retryable: true,
    },
    {
      name: 'SessionAlreadyOwnedError',
      status: 409,
      code: 'session-owned',
      message: /写入占用/,
      retryable: true,
    },
    {
      name: 'WorkspaceSessionDeleteFailedError',
      status: 500,
      code: 'session-delete-failed',
      message: /仍有部分会话未被删除/,
      extra: { remainingSessionIds: [SESSION_ID] },
      remainingSessionIds: [SESSION_ID],
    },
  ]

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      resetState({ error: platformError(scenario.name, scenario.extra) })
      apply(fakeContext())
      const response = await post({ sessionId: SESSION_ID })
      const body = await response.json()
      assert.equal(response.status, scenario.status)
      assert.equal(body.code, scenario.code)
      assert.match(body.error, scenario.message)
      assert.equal(body.retryable === true, scenario.retryable === true)
      assert.deepEqual(body.remainingSessionIds, scenario.remainingSessionIds)
    })
  }
})

test('contains an unexpected platform failure as a 500 without claiming success', async () => {
  const error = new Error('disk exploded')
  resetState({ error })
  apply(fakeContext())
  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 500)
  const body = await response.json()
  assert.equal(body.code, 'session-delete-failed')
  assert.match(body.error, /disk exploded/)
})

test('keeps a successful deletion successful when derived cache cleanup fails', async () => {
  resetState()
  apply(fakeContext())
  const cacheDirectory = join(home, 'storages', 'session_projcache', 'sessions')
  await mkdir(join(cacheDirectory, `${SESSION_ID}.json`), { recursive: true })

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).projectionCacheRemoved, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /projection cache cleanup failed/)
  await rm(join(cacheDirectory, `${SESSION_ID}.json`), { recursive: true, force: true })
})

test('answers 503 without touching caches when the official registry service is absent', async () => {
  resetState()
  apply(fakeContext({ registry: false }))
  const cache = await seedCache(SESSION_ID)

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 503)
  assert.equal((await response.json()).code, 'session-delete-unavailable')
  assert.deepEqual(state.calls, [])
  assert.ok((await stat(cache)).isFile(), 'no deletion work is attempted without the platform transaction')
})

function attachedContext({ agentStatus = 'idle', childLocked = false, pinnedBefore = [] } = {}) {
  const rootHeader = { id: SESSION_ID, isSeeded: false }
  const childHeader = {
    id: CHILD_ID,
    parentSession: SESSION_ID,
    origin: 'subagent',
    isSeeded: false,
  }
  const rootDirectory = join(home, 'sessions', '--project--', SESSION_ID)
  const childDirectory = join(home, 'sessions', '--project--', CHILD_ID)
  const rootSnapshot = {
    header: rootHeader,
    location: { kind: 'jsonl', path: join(rootDirectory, 'session.v4.jsonl.zstd') },
  }
  const childSnapshot = {
    header: childHeader,
    location: { kind: 'jsonl', path: join(childDirectory, 'session.v4.jsonl.zstd') },
  }
  const archived = new Set()
  let pinned = [...pinnedBefore]
  const accounted = new Set([SESSION_ID, CHILD_ID])
  const stored = new Set([SESSION_ID, CHILD_ID])
  const calls = []
  const emitted = []
  const ctx = {
    get(name) {
      if (name === 'connection') {
        return {
          fetch: {
            register(spec) {
              route = spec
              return () => {}
            },
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return {
          get archivedSessionIds() { return [...archived] },
          get pinnedSessionIds() { return [...pinned] },
          deleteSession: async (id) => {
            calls.push(['deleteSession', id])
            throw platformError('SessionAlreadyOwnedError')
          },
          archiveSession: async (id, options) => {
            calls.push(['archive', id, options])
            archived.add(id)
            pinned = pinned.filter(pinnedId => pinnedId !== id)
          },
          unarchiveSession: async (id) => {
            calls.push(['unarchive', id])
            archived.delete(id)
          },
          pinSession: async (id) => {
            calls.push(['pin', id])
            if (!pinned.includes(id)) pinned = [id, ...pinned]
          },
          unpinSession: async (id) => {
            calls.push(['unpin', id])
            pinned = pinned.filter(pinnedId => pinnedId !== id)
          },
          list: () => [{
            accounts: (id) => accounted.has(id),
            detachSession: async (id) => {
              calls.push(['detach', id])
              accounted.delete(id)
            },
          }],
        }
      }
      if (name === 'sessions') {
        return {
          get: (id) => (id === SESSION_ID ? { id, header: rootHeader } : undefined),
          list: () => [{ id: SESSION_ID, header: rootHeader }],
        }
      }
      if (name === 'agents') {
        return {
          get: (id) => (id === SESSION_ID ? { id, status: agentStatus } : undefined),
        }
      }
      if (name === 'sessionPersistence') {
        return {
          list: async () => [
            ...(stored.has(SESSION_ID) ? [rootSnapshot] : []),
            ...(stored.has(CHILD_ID) ? [childSnapshot] : []),
          ],
          stat: async (id) => {
            if (!stored.has(id)) return undefined
            const snapshot = id === SESSION_ID ? rootSnapshot : id === CHILD_ID ? childSnapshot : undefined
            return snapshot !== undefined && existsSync(snapshot.location.path) ? snapshot : undefined
          },
          reserveDeletion: async (id) => {
            calls.push(['reserve', id])
            if (childLocked && id === CHILD_ID) throw platformError('SessionAlreadyOwnedError')
            const snapshot = id === SESSION_ID ? rootSnapshot : childSnapshot
            return {
              delete: async () => {
                calls.push(['delete', id])
                stored.delete(id)
                await rm(dirname(snapshot.location.path), { recursive: true, force: true })
              },
              release: async () => { calls.push(['release', id]) },
            }
          },
        }
      }
      return undefined
    },
    emit(name, id) { emitted.push([name, id]) },
    logger: { warn(message) { warnings.push(message) } },
  }
  return { ctx, calls, emitted, archived, accounted, stored, rootDirectory, childDirectory }
}

test('falls back for a locally attached Agent and removes the Workspace accounts, logs, and caches', async () => {
  resetState()
  const attached = attachedContext()
  apply(attached.ctx, { releaseTimeoutMs: 100 })
  const { rootDirectory, childDirectory } = attached
  await mkdir(rootDirectory, { recursive: true })
  await mkdir(childDirectory, { recursive: true })
  await writeFile(join(rootDirectory, 'session.v4.jsonl.zstd'), 'root')
  await writeFile(join(childDirectory, 'session.v4.jsonl.zstd'), 'child')
  await seedCache(SESSION_ID)
  await seedCache(CHILD_ID)

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    deleted: true,
    sessionId: SESSION_ID,
    deletedSessionIds: [SESSION_ID, CHILD_ID],
    projectionCacheRemoved: 2,
    directories: 2,
    strategy: 'attached',
  })
  assert.deepEqual(attached.calls, [
    ['deleteSession', SESSION_ID],
    ['archive', SESSION_ID, { stopActivity: true }],
    ['reserve', CHILD_ID],
    ['delete', CHILD_ID],
    ['release', CHILD_ID],
    ['detach', SESSION_ID],
    ['detach', CHILD_ID],
    ['unpin', SESSION_ID],
    ['unpin', CHILD_ID],
    ['unarchive', CHILD_ID],
  ])
  assert.equal(attached.accounted.size, 0, 'the Workspace no longer accounts either deleted Session')
  const persistence = attached.ctx.get('sessionPersistence')
  assert.equal(await persistence.stat(SESSION_ID), undefined, 'the persistence backend no longer reports the root')
  assert.equal(await persistence.stat(CHILD_ID), undefined, 'the persistence backend no longer reports the child')
  assert.ok(attached.archived.has(SESSION_ID), 'the archive gate stays in place for the residual local Agent')
  assert.deepEqual(attached.emitted, [
    ['api-session/removed', SESSION_ID],
    ['api-session/removed', CHILD_ID],
  ])
  await assert.rejects(stat(rootDirectory))
  await assert.rejects(stat(childDirectory))
  await assert.rejects(stat(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION_ID}.json`)))
})

test('refuses an attached deletion when a descendant is locked by another process', async () => {
  resetState()
  const attached = attachedContext({ childLocked: true })
  apply(attached.ctx, { releaseTimeoutMs: 100 })
  await mkdir(attached.rootDirectory, { recursive: true })
  await mkdir(attached.childDirectory, { recursive: true })
  await writeFile(join(attached.rootDirectory, 'session.v4.jsonl.zstd'), 'root')
  await writeFile(join(attached.childDirectory, 'session.v4.jsonl.zstd'), 'child')

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'session-owned')
  assert.ok((await stat(attached.rootDirectory)).isDirectory(), 'descendants-first order leaves the root intact')
  assert.ok((await stat(attached.childDirectory)).isDirectory(), 'the locked child survives')
  assert.equal(attached.archived.size, 0, 'the borrowed archive gate is restored before any file mutation')
  assert.ok(!attached.calls.some(([name]) => name === 'delete'), 'no member was deleted')
})

test('does not fall back for a lock held by another process', async () => {
  resetState()
  const ctx = fakeContext()
  const originalGet = ctx.get
  ctx.get = (name) => {
    if (name === 'workspaceRegistry') {
      return {
        deleteSession: async (id) => {
          state.calls.push(id)
          throw platformError('SessionAlreadyOwnedError')
        },
      }
    }
    if (name === 'sessions' || name === 'agents') return undefined
    return originalGet(name)
  }
  apply(ctx)

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'session-owned')
  assert.deepEqual(state.calls, [SESSION_ID])
})

test('restores the borrowed archive gate and pin when a running Agent does not quiesce', async () => {
  resetState()
  const attached = attachedContext({ agentStatus: 'running', pinnedBefore: [SESSION_ID] })
  apply(attached.ctx, { releaseTimeoutMs: 0 })
  const { rootDirectory } = attached
  await mkdir(rootDirectory, { recursive: true })

  const response = await post({ sessionId: SESSION_ID })
  assert.equal(response.status, 409)
  const body = await response.json()
  assert.equal(body.code, 'session-release-timeout')
  assert.equal(body.retryable, true)
  assert.ok((await stat(rootDirectory)).isDirectory(), 'the log survives an incomplete stop')
  assert.equal(attached.archived.size, 0, 'a refusal does not leave a borrowed archive mark')
  assert.ok(attached.calls.some(([name]) => name === 'unarchive'))
  assert.equal(attached.ctx.get('workspaceRegistry').pinnedSessionIds[0], SESSION_ID)
})

test('rejects malformed requests before calling the registry', async () => {
  resetState()
  apply(fakeContext())
  for (const body of [
    { sessionId: '../../etc' },
    { sessionId: '' },
    {},
    [1, 2, 3],
    null,
    'not json',
  ]) {
    const response = await post(body)
    assert.equal(response.status, 400)
    assert.ok(['invalid-request', 'invalid-session-id'].includes((await response.json()).code))
  }
  assert.deepEqual(state.calls, [])
})

test('stays inert without the connection carrier', () => {
  resetState()
  apply({
    get: () => undefined,
    logger: { warn: (message) => warnings.push(message) },
  })
  assert.equal(route, undefined)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /connection\.fetch is unavailable/)
})
