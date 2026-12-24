import { multicast, Observable, Subject, Subscription } from "observable-fns"
import { retryDelay } from "~Generic/lib/retry-delay"
import { raiseConnectionError, ServiceID } from "../net-worker/errors"
import { createIntervalRunner, handleConnectionState } from "./connection"

const subscriptionReset = new Subject<void>()

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function resetSubscriptions() {
  // tslint:disable-next-line no-console
  console.debug("Resetting net-worker subscriptions…")
  subscriptionReset.next()
}

interface RefreshResult {
  changed: boolean
  /** The latest one the server knew. Some answers do not tell */
  ledger?: number
}

interface RefreshRequirement {
  /** The server must know this ledger */
  ledger?: number
  /** For a change in an unknown ledger */
  untilChanged?: boolean
}

/**
 * Returns a function that requests a refresh, at once and never two at the same time. Repeats it after an error, and
 * 5 times as long as the server is behind.
 */
export function createRefresher(refresh: () => Promise<RefreshResult>) {
  let isRunning = false
  let requests = 0
  let requiredLedger = 0
  let stopped = false
  let untilChanged = false
  let wakeUp = () => undefined as void

  const sleep = (ms: number) =>
    new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms)
      wakeUp = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  async function run() {
    let failures = 0
    let retries = 0

    while (!stopped) {
      const handledRequests = requests
      let result: RefreshResult | undefined

      try {
        result = await refresh()
        failures = 0
        untilChanged = untilChanged && !result.changed
      } catch (error) {
        failures += 1
      }

      if (requests !== handledRequests) {
        retries = 0
      } else if (!result) {
        await sleep(retryDelay(failures - 1))
      } else {
        const isBehind = result.ledger ? result.ledger < requiredLedger : requiredLedger > 0 && !result.changed

        if ((!isBehind && !untilChanged) || retries === 5) {
          break
        }
        await sleep(500 * 2 ** retries++)
      }
    }
    isRunning = false
    requiredLedger = 0
    untilChanged = false
  }

  return {
    request(requirement: RefreshRequirement = {}) {
      requests += 1
      requiredLedger = Math.max(requiredLedger, requirement.ledger || 0)
      untilChanged = untilChanged || Boolean(requirement.untilChanged)

      if (isRunning) {
        wakeUp()
      } else {
        isRunning = true
        run()
      }
    },
    stop() {
      stopped = true
      wakeUp()
    }
  }
}

export interface SubscriberImplementation<ValueT, UpdateT = ValueT> {
  applyUpdate(update: UpdateT): Promise<ValueT>
  fetchUpdate(streamedUpdate?: UpdateT): Promise<UpdateT | undefined>
  handleError?(error: Error): void
  init(): Promise<ValueT | undefined>
  shouldApplyUpdate(update: UpdateT): boolean
  subscribeToUpdates(): Observable<UpdateT>
}

export function subscribeToUpdatesAndPoll<ValueT, UpdateT = ValueT>(
  implementation: SubscriberImplementation<ValueT, UpdateT>,
  serviceID: ServiceID,
  options?: { retryFetchOnNoUpdate: boolean }
): Observable<ValueT> {
  const { retryFetchOnNoUpdate = true } = options || {}
  let lastConnectionErrorTime = 0

  return multicast(
    new Observable<ValueT>(observer => {
      let cancelled = false
      let failedSetups = 0
      let stopWaitingForSetup = () => undefined as void
      let resetSubscription: Subscription<void> = { unsubscribe: () => undefined } as any

      let unsubscribe = () => {
        cancelled = true
        interval.stop()
        stopWaitingForSetup()
        resetSubscription.unsubscribe()
      }

      const handleConnectionError = (error: Error) => {
        if (cancelled) {
          return
        }

        if (navigator.onLine !== false && Date.now() - lastConnectionErrorTime < 3000) {
          // double trouble
          raiseConnectionError(error, serviceID)
        }
        lastConnectionErrorTime = Date.now()
      }

      const handleUnexpectedError = (error: Error) => {
        try {
          if (implementation.handleError) {
            implementation.handleError(error)
          } else {
            throw error
          }
        } catch (error) {
          observer.error(error)
        }
      }

      const handleSetupError = (error: Error) => {
        if (cancelled) {
          return
        }

        handleConnectionError(error)

        const retry = () => {
          stopWaitingForSetup()
          setup().catch(handleSetupError)
        }
        const timer = setTimeout(retry, retryDelay(failedSetups))
        const unsubscribeFromConnectionState = handleConnectionState({ onOnline: retry })
        failedSetups += 1

        stopWaitingForSetup = () => {
          clearTimeout(timer)
          unsubscribeFromConnectionState()
        }
      }

      // A streamed update announces a change that a server which is behind may not have yet, so it is worth retrying.
      // The update itself does not tell where it came from, as a streamed one can be `null` or `undefined`, too.
      const fetchAndApplyUpdate = async (
        streamedUpdate: UpdateT | undefined,
        retryOnNoUpdate: boolean,
        retry: number = 0
      ): Promise<void> => {
        try {
          let update: UpdateT | undefined

          try {
            update = await implementation.fetchUpdate(streamedUpdate)
          } catch (error) {
            return handleConnectionError(error as Error)
          }

          if (update && implementation.shouldApplyUpdate(update)) {
            const applied = await implementation.applyUpdate(update)
            observer.next(applied)
          } else if (retryOnNoUpdate && retry < 5) {
            // tslint:disable-next-line no-bitwise
            await delay(500 * (1 << retry))
            return fetchAndApplyUpdate(streamedUpdate, retryOnNoUpdate, retry + 1)
          }
        } catch (error) {
          handleUnexpectedError(error as Error)
        }
      }

      const interval = createIntervalRunner(() => {
        if (navigator.onLine !== false) {
          fetchAndApplyUpdate(undefined, false)
        }
      }, 60_000)

      const setup = async () => {
        const setupValue = await implementation.init()

        if (setupValue) {
          observer.next(setupValue)
        }

        if (cancelled) {
          return
        }

        const subscription = implementation.subscribeToUpdates().subscribe(
          update => {
            failedSetups = 0
            fetchAndApplyUpdate(update, retryFetchOnNoUpdate).catch(handleUnexpectedError)
            interval.reset()
          },
          // The updates have ended, so start again
          handleSetupError,
          () => {
            observer.complete()
            unsubscribe()

            // We assume the source entity we subscribed to does not exist anymore
          }
        )

        unsubscribe = () => {
          cancelled = true
          interval.stop()
          stopWaitingForSetup()
          resetSubscription.unsubscribe()
          subscription.unsubscribe()
        }
      }

      setup().catch(handleSetupError)

      // Do not shorten to `return unsubscribe`, as we always want to call the current `unsubscribe`
      resetSubscription = subscriptionReset.subscribe(() => unsubscribe())

      // Do not shorten to `return unsubscribe`, as we always want to call the current `unsubscribe`
      return () => unsubscribe()
    })
  )
}
