/** A deletion failure carrying the HTTP contract the browser half renders. */
export class SessionDeleteFailure extends Error {
  constructor(status, code, message, options = {}) {
    super(message)
    this.name = 'SessionDeleteFailure'
    this.status = status
    this.code = code
    this.retryable = options.retryable === true
    if (options.remainingSessionIds !== undefined) {
      this.remainingSessionIds = options.remainingSessionIds
    }
  }
}

export function errorName(error) {
  return error instanceof Error ? error.name : ''
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Translate the platform's typed failures into stable route responses. */
export function failureFromPlatform(error, sessionId) {
  const name = errorName(error)

  if (name === 'WorkspaceUnknownSessionError') {
    return new SessionDeleteFailure(404, 'session-not-found', `未找到会话 ${sessionId}，它可能已经被删除。`)
  }
  if (name === 'WorkspaceSessionDeleteOriginError') {
    return new SessionDeleteFailure(
      409,
      'session-delete-origin',
      '该会话是子代理会话，只能随创建它的主会话一起删除。',
    )
  }
  if (name === 'WorkspaceSessionDeleteUnsupportedError') {
    return new SessionDeleteFailure(
      501,
      'session-delete-unsupported',
      '当前会话存储后端不支持永久删除会话。',
    )
  }
  if (name === 'WorkspaceSessionReleaseTimeoutError') {
    return new SessionDeleteFailure(
      409,
      'session-release-timeout',
      '会话仍被其他工作占用，停止和释放未在限定时间内完成；请稍后重试。',
      { retryable: true },
    )
  }
  if (name === 'SessionAlreadyOwnedError') {
    return new SessionDeleteFailure(
      409,
      'session-owned',
      '会话仍被写入占用，请关闭占用它的窗口或进程后重试。',
      { retryable: true },
    )
  }
  if (name === 'WorkspaceSessionDeleteFailedError') {
    const remainingSessionIds = Array.isArray(error?.remainingSessionIds)
      ? [...error.remainingSessionIds]
      : undefined
    const hasRemaining = remainingSessionIds !== undefined && remainingSessionIds.length > 0
    return new SessionDeleteFailure(
      500,
      'session-delete-failed',
      hasRemaining ? '删除会话时发生错误，仍有部分会话未被删除，请重试。' : '删除会话时发生错误，请重试。',
      remainingSessionIds === undefined ? {} : { remainingSessionIds },
    )
  }

  return new SessionDeleteFailure(500, 'session-delete-failed', `删除会话失败：${errorMessage(error)}`)
}

/** Build the JSON body for a failed deletion response. */
export function failureBody(error) {
  const body = { error: error.message, code: error.code }
  if (error.retryable) body.retryable = true
  if (error.remainingSessionIds !== undefined) {
    body.remainingSessionIds = error.remainingSessionIds
  }
  return body
}
