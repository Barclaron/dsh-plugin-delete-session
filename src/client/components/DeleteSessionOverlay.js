/** The shell.overlay entry owns the dialog and its success notice. */
export function createDeleteSessionOverlay({
  React,
  jsx,
  jsxs,
  Fragment,
  primitives,
  store,
  DeleteSessionForm,
}) {
  const { usePendingRequest, publish, setOverlayMounted } = store

  function DeleteSessionOverlay(props) {
    const request = usePendingRequest()
    const [notice, setNotice] = React.useState(false)
    React.useEffect(() => {
      setOverlayMounted(true)
      return () => { setOverlayMounted(false) }
    }, [])

    const settle = () => publish(null)
    const deleted = (strategy) => {
      publish(null)
      setNotice(true)
      if (strategy !== 'attached' && typeof props.refreshSessionList === 'function') props.refreshSessionList()
    }

    return jsxs(Fragment, {
      children: [
        request === null
          ? null
          : jsx(DeleteSessionForm, { request, settle, deleted }, String(request.sessionId)),
        notice && primitives.Toast !== undefined
          ? jsx(primitives.Toast, { text: '对话已删除', onDone: () => setNotice(false) })
          : null,
      ],
    })
  }

  return DeleteSessionOverlay
}
