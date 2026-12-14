import {useSyncExternalStore} from 'react'

// Polling and terminal callbacks run outside React. Publish immutable snapshots
// only to the view that owns the corresponding DOM subtree.
export function viewStore<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  const read = () => value
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  return {
    set(next: T) {
      if (Object.is(next, value)) return
      value = next
      for (const listener of listeners) listener()
    },
    useSnapshot() {
      return useSyncExternalStore(subscribe, read, () => initial)
    },
  }
}
