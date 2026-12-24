import { Observable, ObservableLike } from "observable-fns"
import { workers, NetWorker } from "~Workers/worker-controller"

let netWorker: NetWorker | undefined

/** Subscribes as soon as the worker has started, without suspending until then */
export function observeNetWorker<T>(subscribe: (worker: NetWorker) => ObservableLike<T>): Observable<T> {
  return new Observable<T>(observer => {
    let isCancelled = false
    let subscription: { unsubscribe(): void } | undefined

    workers.then(
      initializedWorkers => {
        if (!isCancelled) {
          subscription = subscribe(initializedWorkers.netWorker).subscribe(observer) as { unsubscribe(): void }
        }
      },
      error => observer.error(error)
    )
    return () => {
      isCancelled = true
      subscription?.unsubscribe()
    }
  })
}

/** Suspends until the worker has started, so not for anything that saved data is enough for */
export function useNetWorker() {
  if (netWorker) {
    return netWorker
  } else {
    // Suspend React component
    throw workers.then(initializedWorkers => {
      netWorker = initializedWorkers.netWorker
    })
  }
}
