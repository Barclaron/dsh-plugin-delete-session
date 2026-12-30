import { rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { isSessionId } from './session-id.js'

/** Resolve `DSH_HOME` the way the installed Harness does. */
export function dshHome() {
  const configured = process.env['DSH_HOME']
  return configured !== undefined && configured !== '' ? configured : join(homedir(), '.dsh')
}

/**
 * Remove the derived projection-cache entry for every Session the platform
 * deleted. Cache removal is best-effort; a stale checkpoint cannot recreate a
 * deleted Session, so a filesystem failure is reported to the caller without
 * turning a successful deletion into an error.
 */
export async function removeProjectionCaches(sessionIds) {
  const removed = []
  const errors = []
  const root = join(dshHome(), 'storages', 'session_projcache', 'sessions')

  for (const sessionId of sessionIds) {
    if (!isSessionId(sessionId)) continue
    const file = join(root, `${sessionId}.json`)
    try {
      await stat(file)
      await rm(file, { force: true })
      removed.push(sessionId)
    } catch (error) {
      if (error?.code !== 'ENOENT') errors.push({ sessionId, error })
    }
  }

  return { removed, errors }
}
