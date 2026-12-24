---
id: T04
title: Recover from failed loads without a reload
status: done
needs: [T00]
spec: ["3.1 (B2)", "6.1 (errors are never remembered)", "6.8"]
meets: [A2 in part, A4 in part]
---

## Goal

A failed request no longer breaks a card or screen until the app is reloaded.

## Files

- `src/Generic/hooks/_caches.ts`: only `createCache`
- `src/Generic/components/ErrorBoundaries.tsx`
- `src/Workers/net-worker/stellar-network.ts`: only `checkHorizonOrFailover`, which must not fail when all servers are down. Otherwise the app waits for the server selection forever, and no request is made that could be retried. T09 removes the function
- new: `src/Generic/lib/retry-delay.ts`, tests for it and for `createCache`
- new: `e2e/recovery.spec.ts`
- `e2e/harness.spec.ts`: the B2 test passes without `test.fail()`, since a retry goes to the next server

## Contract

```ts
// src/Generic/lib/retry-delay.ts — used by T12 and T15 too
/** 1, 2, 4 … 60 s for attempt 0, 1, 2 …, with random jitter of up to 25% */
export function retryDelay(attempt: number, random?: () => number): number

// src/Generic/hooks/_caches.ts
/** True for errors that came from a cache's fetcher, as opposed to bugs */
export function isLoadError(error: unknown): boolean
```

## Do

1. In `suspend`, a stored error expires after 1 s, together with its rejected promise. Do not delete it at once: React may render the failed component twice, and the comment in the code warns about endless render loops.
2. Error boundaries render their children again for load errors only: after `retryDelay`, on `online`, on the `app:resume` window message, and when the user taps "Retry". Reset the attempt count after a successful render. Clean up timers and listeners on unmount.
3. Other errors behave as today.

## Done when

- [unit] `retryDelay` stays within its limits for attempts 0 to 10. A stored error is thrown before 1 s and fetched again after it. `isLoadError` is false for an ordinary `Error`.
- [e2e] Started with all servers down: the card shows an error. After they come up, the balance appears within 10 s, without a reload.
- [e2e] The same, but the retry is triggered at once by the `online` event, by an `app:resume` message, and by the "Retry" button. One test each.
- [e2e] While all servers are down for 10 s, each failing item makes at most 5 attempts.
- [unit] The boundary's rule for automatic retries is a pure function: yes for load errors, no for ordinary errors.
