import { SessionDeleteFailure, errorMessage } from './errors.js'

/** Configured quiescence wait, defaulting to 12 seconds. */
export function releaseTimeout(config) {
  if (config !== null && typeof config === 'object'
    && typeof config.releaseTimeoutMs === 'number' && config.releaseTimeoutMs >= 0) {
    return config.releaseTimeoutMs
  }
  return 12_000
}

/** Collect the root plus its subagent and side-conversation descendants. */
function collectDeletionSet(rootId, headers) {
  const children = new Map()
  for (const header of headers) {
    if (header?.parentSession === undefined) continue
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    const list = children.get(header.parentSession)
    if (list === undefined) children.set(header.parentSession, [header.id])
    else if (!list.includes(header.id)) list.push(header.id)
  }
  const ids = [rootId]
  const seen = new Set(ids)
  for (let index = 0; index < ids.length; index += 1) {
    for (const child of children.get(ids[index]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      ids.push(child)
    }
  }
  return ids
}

/**
 * Read the platform's stored and live headers for one deletion set. The
 * persistence snapshots are also the authoritative source of each Session's
 * physical log location and backend kind.
 */
export async function deletionSetFor(ctx, rootId) {
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined
    || typeof persistence.list !== 'function'
    || typeof persistence.stat !== 'function'
    || typeof persistence.reserveDeletion !== 'function') {
    throw new SessionDeleteFailure(
      503,
      'session-delete-unavailable',
      '当前 DSH 没有可用的会话持久化删除接口，无法安全清理驻留会话。',
    )
  }

  let stored
  try {
    stored = await persistence.list()
  } catch (error) {
    throw new SessionDeleteFailure(500, 'session-delete-failed', `读取会话存储失败：${errorMessage(error)}`)
  }
  if (!Array.isArray(stored)) {
    throw new SessionDeleteFailure(500, 'session-delete-failed', '会话持久化服务返回了无效的会话列表。')
  }

  const headers = []
  const snapshots = new Map()
  for (const snapshot of stored) {
    if (snapshot?.header?.id === undefined) continue
    headers.push(snapshot.header)
    snapshots.set(snapshot.header.id, snapshot)
    const kind = snapshot.location?.kind
    if (kind !== undefined && kind !== 'jsonl') {
      throw new SessionDeleteFailure(
        501,
        'session-delete-unsupported',
        `当前持久化后端类型 ${kind} 不支持驻留会话兜底删除。`,
      )
    }
  }
  try {
    const live = ctx.get('sessions')?.list?.()
    if (Array.isArray(live)) {
      for (const session of live) {
        if (session?.header !== undefined) headers.push(session.header)
      }
    }
  } catch {
    // The stored headers above cover the persistent membership of the set.
  }

  return { sessionIds: collectDeletionSet(rootId, headers), snapshots }
}

/** Wait for local Agents in a deletion set to leave the running state. */
export async function waitForQuiescence(ctx, sessionIds, timeoutMs) {
  const agents = ctx.get('agents')
  if (agents === undefined || typeof agents.get !== 'function') return false
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const running = sessionIds.some(id => agents.get(id)?.status === 'running')
    if (!running) return true
    if (Date.now() >= deadline) return false
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}
