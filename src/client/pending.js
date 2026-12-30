/**
 * The request awaiting confirmation lives outside the row's popover because
 * the popover unmounts as soon as its menu closes. One pending confirmation
 * exists by design; a newer request replaces the previous one.
 */
export function createPendingStore(React) {
  let pending = null
  const listeners = new Set()
  let overlayMounted = false

  function publish(next) {
    pending = next
    for (const listener of [...listeners]) listener()
  }

  function usePendingRequest() {
    const [value, setValue] = React.useState(pending)
    React.useEffect(() => {
      const listener = () => setValue(pending)
      listeners.add(listener)
      listener()
      return () => { listeners.delete(listener) }
    }, [])
    return value
  }

  function setOverlayMounted(value) {
    overlayMounted = value
  }

  function isOverlayMounted() {
    return overlayMounted
  }

  return { publish, usePendingRequest, setOverlayMounted, isOverlayMounted }
}
