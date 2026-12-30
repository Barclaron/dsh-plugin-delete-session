/**
 * Session ids are single path segments. DSH mints `session-<uuid>`; this
 * guard keeps a malformed request or a bad platform return from escaping the
 * projection-cache directory.
 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Whether a value is a safe, concrete Session id. */
export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}
