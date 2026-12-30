import { DELETE_ROUTE } from './constants.js'

/** Resolve a Host route against the page base so a sub-path deployment works. */
function hostBase() {
  if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== '') {
    return document.baseURI
  }
  const origin = globalThis.location?.origin
  return origin !== undefined && origin !== null && origin !== 'null' && origin !== ''
    ? `${origin}/`
    : (globalThis.location?.href ?? 'http://dsh.internal/')
}

/**
 * Ask the Host half to delete one Session. A refusal is a result rather than
 * an exception so the dialog can keep the Host's own reason on screen.
 */
export async function requestDelete(sessionId) {
  const response = await fetch(new URL(DELETE_ROUTE, hostBase()).href, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  })
  if (response.ok) {
    let parsed
    try {
      parsed = await response.json()
    } catch {
      parsed = undefined
    }
    return {
      ok: true,
      strategy: typeof parsed?.strategy === 'string' ? parsed.strategy : undefined,
    }
  }

  const detail = await response.text().catch(() => '')
  let parsed
  try {
    parsed = JSON.parse(detail)
  } catch {
    parsed = undefined
  }
  const message = typeof parsed?.error === 'string' && parsed.error !== ''
    ? parsed.error
    : (detail === '' ? `HTTP ${response.status}` : detail)
  return {
    ok: false,
    message,
    code: typeof parsed?.code === 'string' ? parsed.code : undefined,
    retryable: parsed?.retryable === true,
  }
}
