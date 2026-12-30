import { deleteAttachedSession } from './attached-delete.js'
import {
  SessionDeleteFailure,
  errorMessage,
  errorName,
  failureFromPlatform,
} from './errors.js'
import { removeProjectionCaches } from './projection-cache.js'

function locallyAttached(ctx, sessionId) {
  try {
    return ctx.get('sessions')?.get?.(sessionId) !== undefined
      || ctx.get('agents')?.get?.(sessionId) !== undefined
  } catch {
    return false
  }
}

/**
 * Delete one Session. Cold Sessions use the Harness-owned transaction first.
 * When that transaction cannot take the write handle of a locally attached
 * Agent, use the guarded attached-Session path so the Workspace accounting is
 * still removed instead of leaving a ghost row.
 */
export async function deleteSession(ctx, sessionId, config = {}) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.deleteSession !== 'function') {
    throw new SessionDeleteFailure(
      503,
      'session-delete-unavailable',
      '当前 DSH 未提供官方会话删除服务，插件无法安全删除会话。',
    )
  }

  let deletedSessionIds
  try {
    deletedSessionIds = [...await registry.deleteSession(sessionId)]
  } catch (error) {
    if (errorName(error) === 'SessionAlreadyOwnedError' && locallyAttached(ctx, sessionId)) {
      return deleteAttachedSession(ctx, sessionId, config)
    }
    throw failureFromPlatform(error, sessionId)
  }

  const cleanup = await removeProjectionCaches(deletedSessionIds)
  for (const { sessionId: id, error } of cleanup.errors) {
    ctx.logger?.warn?.(`delete-session: projection cache cleanup failed for ${id}: ${errorMessage(error)}`)
  }

  return {
    deleted: true,
    sessionId,
    deletedSessionIds,
    projectionCacheRemoved: cleanup.removed.length,
    strategy: 'platform',
  }
}
