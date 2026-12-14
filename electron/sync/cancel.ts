/**
 * Cancel for a running sync. A sync runs inside `runCancellable`; every hub
 * request made from it (hub-fetch.ts) carries the sync's abort signal, so
 * Cancel stops the file moving right now and makes every later request of
 * that sync fail at once. Requests made outside a sync (the live events
 * stream) are not touched.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const store = new AsyncLocalStorage<AbortSignal>()

export const CANCELLED_MESSAGE = 'Sync cancelled.'

export function cancelledError(): Error {
  const err = new Error(CANCELLED_MESSAGE)
  err.name = 'SyncCancelled'
  return err
}

export function runCancellable<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
  return store.run(signal, job)
}

/**
 * Runs `fn` as if outside any sync. For listeners a sync sets off that start
 * long-lived work (the live events stream and what its events do): it must
 * not be stopped by that sync's Cancel.
 */
export function outsideSync<T>(fn: () => T): T {
  return store.exit(fn)
}

/** `signal` plus the running sync's cancel, when there is one. */
export function withCancel(signal: AbortSignal): AbortSignal {
  const cancel = store.getStore()
  return cancel ? AbortSignal.any([signal, cancel]) : signal
}
