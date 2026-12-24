---
id: T04
title: Recover from failed loads without a reload
status: todo
needs: []
spec: ["3.1 (B2)", "6.1 (errors are never remembered)", "6.8"]
meets: [A2 in part, A4 in part]
---

## Goal

A failed request no longer breaks a card or screen until the app is reloaded.

## Files

- `src/Generic/hooks/_caches.ts`: only `createCache`
- `src/Generic/components/ErrorBoundaries.tsx`
- `i18n/locales/en/generic.json`
- new: `src/Generic/lib/retry-delay.ts`, tests for it and for `createCache`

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

- Unit tests cover error expiry and `retryDelay`.
- In the running app, start with all Horizon requests blocked, then unblock them: the account card recovers by itself.
- With requests blocked, each failing item makes at most one attempt per delay. No render loop.
