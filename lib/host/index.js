import { DELETE_SESSION_PATH, handleDeleteRequest } from './route.js'

/** Plugin identity surfaced by the loader. */
export const name = 'delete-session'

/** The connection carrier owns the single `/api` route registry. */
export const inject = ['connection']

export { DELETE_SESSION_PATH }

/**
 * Install the delete route. The Workspace registry is resolved per request so
 * a composition without it stays loadable and reports an explicit 503.
 */
export function apply(ctx, config = {}) {
  const connection = ctx.get('connection')
  if (connection?.fetch?.register === undefined) {
    ctx.logger?.warn?.('delete-session: connection.fetch is unavailable; the route was not registered')
    return
  }

  connection.fetch.register({
    path: DELETE_SESSION_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleDeleteRequest(ctx, request, config),
  })
}
