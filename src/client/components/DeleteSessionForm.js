import { requestDelete } from '../api.js'
import { CONFIRM_TITLE, confirmBody } from '../constants.js'

/** One confirmation dialog. A refusal stays visible with the Host's reason. */
export function createDeleteSessionForm({ React, jsx, jsxs, Fragment, primitives }) {
  function DeleteSessionForm({ request, settle, deleted }) {
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState(null)

    const close = () => {
      if (busy) return
      settle()
    }

    const run = () => {
      if (busy) return
      setBusy(true)
      setError(null)
      requestDelete(request.sessionId)
        .then((result) => {
          setBusy(false)
          if (result.ok) {
            deleted(result.strategy)
            return
          }
          setError(result.message)
        })
        .catch((reason) => {
          setBusy(false)
          setError(reason instanceof Error ? reason.message : String(reason))
        })
    }

    const body = confirmBody(request.displayTitle)
    const errorLine = error === null
      ? null
      : jsx('div', { className: 'dsh-delete-session-error', role: 'alert', children: error })
    const actions = [
      { label: '取消', primary: false, onClick: close },
      { label: busy ? '正在停止并删除…' : '删除', primary: true, onClick: run },
    ]

    if (primitives.Modal !== undefined) {
      return jsx(primitives.Modal, {
        open: true,
        onClose: close,
        closeLabel: '关闭',
        title: CONFIRM_TITLE,
        description: body,
        footer: jsx(Fragment, {
          children: actions.map(action => jsx(primitives.Button, {
            key: action.label,
            variant: action.primary ? 'primary' : 'outline',
            disabled: busy,
            onClick: action.onClick,
            children: action.label,
          })),
        }),
        children: errorLine,
      })
    }

    return jsx('div', {
      className: 'dsh-delete-session-overlay',
      onClick: close,
      children: jsxs('div', {
        className: 'dsh-delete-session-card',
        role: 'dialog',
        'aria-modal': 'true',
        onClick: (event) => event.stopPropagation(),
        children: [
          jsx('h2', { children: CONFIRM_TITLE }),
          jsx('p', { children: body }),
          errorLine,
          jsx('div', {
            className: 'dsh-delete-session-actions',
            children: actions.map(action => jsx('button', {
              key: action.label,
              type: 'button',
              disabled: busy,
              onClick: action.onClick,
              children: action.label,
            })),
          }),
        ],
      }),
    })
  }

  return DeleteSessionForm
}
