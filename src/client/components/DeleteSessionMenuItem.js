import { requestDelete } from '../api.js'
import { CONFIRM_TITLE, confirmBody } from '../constants.js'

function noop() {}

/**
 * One Session row's "..." menu entry. It asks the overlay entry for
 * confirmation because that entry survives the menu unmounting. If the
 * overlay is absent, it falls back to native confirm, request, and alert.
 */
export function createDeleteSessionMenuItem({ jsx, primitives, store }) {
  const { publish, isOverlayMounted } = store

  function DeleteSessionMenuItem(props) {
    const sessionId = props.sessionId
    const displayTitle =
      typeof props.displayTitle === 'string' && props.displayTitle !== ''
        ? props.displayTitle
        : String(sessionId)
    const useMenuOpenState = typeof props.useMenuOpenState === 'function' ? props.useMenuOpenState : null
    const menuState = useMenuOpenState !== null ? useMenuOpenState() : null
    const setMenuOpen = menuState !== null && typeof menuState[1] === 'function' ? menuState[1] : noop

    const select = () => {
      setMenuOpen(false)
      if (!isOverlayMounted()) {
        if (typeof window === 'undefined' || typeof window.confirm !== 'function') return
        if (!window.confirm(confirmBody(displayTitle))) return
        const reportFailure = (message) => {
          console.error('delete-session: delete failed', message)
          if (typeof window.alert === 'function') window.alert(`删除失败：${message}`)
        }
        requestDelete(sessionId)
          .then((result) => {
            if (!result.ok) {
              reportFailure(result.message)
              return
            }
            if (result.strategy !== 'attached' && typeof props.refreshSessionList === 'function') {
              props.refreshSessionList()
            }
          })
          .catch((reason) => {
            reportFailure(reason instanceof Error ? reason.message : String(reason))
          })
        return
      }
      publish({ sessionId, displayTitle })
    }

    return primitives.MenuItemButton !== undefined
      ? jsx(primitives.MenuItemButton, {
        icon: primitives.IconTrashOutlineRegular !== undefined
          ? jsx(primitives.IconTrashOutlineRegular, { size: 14 })
          : undefined,
        onSelect: select,
        children: CONFIRM_TITLE,
      })
      : jsx('button', {
        type: 'button',
        role: 'menuitem',
        className: 'dsh-delete-session-row',
        onClick: select,
        children: CONFIRM_TITLE,
      })
  }

  return DeleteSessionMenuItem
}
