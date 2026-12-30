import { deleteSession } from './delete-session.js'
import { failureBody, SessionDeleteFailure } from './errors.js'
import { isSessionId } from './session-id.js'

/** Exact authenticated route the browser half posts to. */
export const DELETE_SESSION_PATH = '/api/session.delete'

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/**
 * Validate one route request and delegate the destructive work to the
 * platform transaction or its guarded attached-Session fallback.
 */
export async function handleDeleteRequest(ctx, request, config = {}) {
  let body
  try {
    body = await request.json()
  } catch {
    return json(400, { error: '请求体不是有效的 JSON', code: 'invalid-request' })
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return json(400, { error: '请求体必须是 JSON 对象', code: 'invalid-request' })
  }

  const sessionId = body.sessionId
  if (!isSessionId(sessionId)) {
    return json(400, { error: '会话 id 非法', code: 'invalid-session-id' })
  }

  try {
    return json(200, await deleteSession(ctx, sessionId, config))
  } catch (error) {
    if (error instanceof SessionDeleteFailure) {
      return json(error.status, failureBody(error))
    }
    return json(500, {
      error: `删除会话失败：${error instanceof Error ? error.message : String(error)}`,
      code: 'session-delete-failed',
    })
  }
}
