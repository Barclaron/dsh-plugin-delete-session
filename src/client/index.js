import { MENU_SLOT, OVERLAY_SLOT } from './constants.js'
import { createPendingStore } from './pending.js'
import { insertFallbackCss } from './styles.js'
import { createDeleteSessionMenuItem } from './components/DeleteSessionMenuItem.js'
import { createDeleteSessionForm } from './components/DeleteSessionForm.js'
import { createDeleteSessionOverlay } from './components/DeleteSessionOverlay.js'

/**
 * Build the Client plugin from the browser baseline modules. Components keep
 * stable identities for the lifetime of the loaded plugin.
 */
export function createPlugin({ React, jsxRuntime, primitives }) {
  const store = createPendingStore(React)
  const DeleteSessionMenuItem = createDeleteSessionMenuItem({
    jsx: jsxRuntime.jsx,
    primitives,
    store,
  })
  const DeleteSessionForm = createDeleteSessionForm({
    React,
    jsx: jsxRuntime.jsx,
    jsxs: jsxRuntime.jsxs,
    Fragment: jsxRuntime.Fragment,
    primitives,
  })
  const DeleteSessionOverlay = createDeleteSessionOverlay({
    React,
    jsx: jsxRuntime.jsx,
    jsxs: jsxRuntime.jsxs,
    Fragment: jsxRuntime.Fragment,
    primitives,
    store,
    DeleteSessionForm,
  })

  function apply(ctx) {
    insertFallbackCss()
    const slots = ctx.get('slots')
    if (slots === undefined) {
      console.warn('delete-session: the slots service is unavailable; no menu entry was registered')
      return
    }
    const refreshSessionList = () => {
      try {
        const sessions = ctx.get('sessions')
        if (typeof sessions?.refresh !== 'function') return
        const pending = sessions.refresh()
        if (pending !== undefined && typeof pending.catch === 'function') {
          pending.catch((error) => {
            console.warn('delete-session: Session list refresh failed', error)
          })
        }
      } catch (error) {
        console.warn('delete-session: Session list refresh failed', error)
      }
    }

    slots.inject(MENU_SLOT, function* () {
      yield slots.register({
        name: MENU_SLOT,
        id: 'delete-session',
        order: 500,
        inject: () => ({ refreshSessionList }),
      }, DeleteSessionMenuItem)
    })
    slots.inject(OVERLAY_SLOT, function* () {
      yield slots.register({
        name: OVERLAY_SLOT,
        id: 'delete-session-confirm',
        order: 500,
        inject: () => ({ refreshSessionList }),
      }, DeleteSessionOverlay)
    })
  }

  return { apply }
}
