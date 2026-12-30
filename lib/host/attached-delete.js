import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import {
  SessionDeleteFailure,
  errorMessage,
  failureFromPlatform,
} from './errors.js'
import { removeProjectionCaches } from './projection-cache.js'
import {
  deletionSetFor,
  releaseTimeout,
  waitForQuiescence,
} from './session-store.js'

async function bestEffort(operation) {
  try {
    await operation()
  } catch {
    // Cleanup after the durable log removal is best-effort.
  }
}

function locallyAttached(ctx, sessionId) {
  try {
    return ctx.get('sessions')?.get?.(sessionId) !== undefined
      || ctx.get('agents')?.get?.(sessionId) !== undefined
  } catch {
    return false
  }
}

async function deleteStoredSessions(ctx, sessionIds, snapshots, onMutation) {
  const persistence = ctx.get('sessionPersistence')
  let directories = 0

  // Descendants go first so a failed child leaves the root as the retry entry.
  for (const id of [...sessionIds].reverse()) {
    const snapshot = snapshots.get(id) ?? await persistence.stat(id)
    const location = snapshot?.location
    if (location !== undefined && location.kind !== 'jsonl') {
      throw new SessionDeleteFailure(501, 'session-delete-unsupported', '当前持久化后端不支持驻留会话兜底删除。')
    }

    if (locallyAttached(ctx, id)) {
      if (location?.path !== undefined) {
        onMutation()
        await rm(dirname(location.path), { recursive: true, force: true })
        directories += 1
      }
      continue
    }

    const reservation = await persistence.reserveDeletion(id)
    try {
      onMutation()
      await reservation.delete()
    } finally {
      await bestEffort(() => reservation.release())
    }
    if (location?.path !== undefined) directories += 1
  }

  const remainingSessionIds = []
  for (const id of sessionIds) {
    if (await persistence.stat(id) !== undefined) remainingSessionIds.push(id)
  }
  if (remainingSessionIds.length > 0) {
    throw new SessionDeleteFailure(
      500,
      'session-delete-failed',
      '删除后仍有会话存在于持久化存储中，请重试。',
      { remainingSessionIds },
    )
  }
  return directories
}

async function restorePins(ctx, registry, pinnedBefore, sessionId) {
  if (!pinnedBefore.includes(sessionId)) return
  for (const id of pinnedBefore) {
    await bestEffort(() => Promise.resolve(registry.unpinSession?.(id)))
  }
  for (const id of [...pinnedBefore].reverse()) {
    await bestEffort(() => Promise.resolve(registry.pinSession?.(id)))
  }
  ctx.logger?.warn?.('delete-session: restored the pinned Sessions after a refused attached deletion')
}

/**
 * Fallback for a Session whose local Agent still owns its write handle.
 *
 * DSH 0.4.0-rc.1's official `deleteSession` dispatches `workspace/session-stop`
 * but only cancels the ordinary Agent loop. The controller-owned Agent handle
 * is not disposed, so `reserveDeletion` rejects with
 * `SessionAlreadyOwnedError`. This path writes the archive gate first, waits
 * for local turns to quiesce, removes persisted histories descendants-first,
 * detaches every Workspace account, clears pins and caches, and tells
 * connected Clients to drop the Session rows. Non-local members are deleted
 * through `sessionPersistence.reserveDeletion`, so foreign-process locks are
 * still refused. The root archive gate is left in place because the residual
 * local Agent cannot be disposed through a public Host API in this DSH build.
 */
export async function deleteAttachedSession(ctx, sessionId, config) {
  const registry = ctx.get('workspaceRegistry')
  const { sessionIds, snapshots } = await deletionSetFor(ctx, sessionId)
  const archivedBefore = Array.isArray(registry.archivedSessionIds)
    && registry.archivedSessionIds.includes(sessionId)
  const pinnedBefore = Array.isArray(registry.pinnedSessionIds)
    ? [...registry.pinnedSessionIds]
    : []

  if (!archivedBefore) {
    if (typeof registry.archiveSession !== 'function') {
      throw new SessionDeleteFailure(503, 'session-delete-unavailable', '当前 DSH 无法为驻留会话建立归档闸门。')
    }
    try {
      await registry.archiveSession(sessionId, { stopActivity: true })
    } catch (error) {
      throw failureFromPlatform(error, sessionId)
    }
  }

  let deletionStarted = false
  try {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.get !== 'function') {
      throw new SessionDeleteFailure(503, 'session-delete-unavailable', '当前 DSH 无法确认驻留会话的 Agent 状态。')
    }
    const quiescent = await waitForQuiescence(ctx, sessionIds, releaseTimeout(config))
    if (!quiescent) {
      throw new SessionDeleteFailure(
        409,
        'session-release-timeout',
        '会话仍在运行，停止未在限定时间内完成；请稍后重试。',
        { retryable: true },
      )
    }

    const directories = await deleteStoredSessions(ctx, sessionIds, snapshots, () => { deletionStarted = true })

    for (const workspace of registry.list?.() ?? []) {
      for (const id of sessionIds) {
        const accounts = typeof workspace.accounts === 'function'
          ? workspace.accounts(id)
          : workspace.sessionIds?.includes(id) === true
        if (accounts) await bestEffort(() => workspace.detachSession(id))
      }
    }

    for (const id of sessionIds) {
      await bestEffort(() => Promise.resolve(registry.unpinSession?.(id)))
      if (id !== sessionId) await bestEffort(() => Promise.resolve(registry.unarchiveSession?.(id)))
    }

    const cleanup = await removeProjectionCaches(sessionIds)
    for (const { sessionId: id, error } of cleanup.errors) {
      ctx.logger?.warn?.(`delete-session: projection cache cleanup failed for ${id}: ${errorMessage(error)}`)
    }

    for (const id of sessionIds) {
      try {
        ctx.emit?.('api-session/removed', id)
      } catch {
        // The Workspace follow frame still removes the row.
      }
    }

    return {
      deleted: true,
      sessionId,
      deletedSessionIds: sessionIds,
      projectionCacheRemoved: cleanup.removed.length,
      directories,
      strategy: 'attached',
    }
  } catch (error) {
    if (!deletionStarted && !archivedBefore) {
      await bestEffort(() => Promise.resolve(registry.unarchiveSession?.(sessionId)))
      await restorePins(ctx, registry, pinnedBefore, sessionId)
    }
    if (error instanceof SessionDeleteFailure) throw error
    throw failureFromPlatform(error, sessionId)
  }
}
