---
id: T20
title: Show saved balances and orders at startup
status: todo
needs: [T10, T17, T18, T19]
spec: ["6.4"]
meets: [A1, A4, A8]
---

## Goal

On start, balances and orders appear from disk, before the worker or network responds.

**This switches the feature on.** T18 and T19 must be merged first: without them the app would build transactions from old data and show it without its age.

## Files

- `src/Generic/hooks/_caches.ts`, `src/Generic/hooks/stellar-subscriptions.ts`, `src/Generic/hooks/workers.ts`
- `src/App/contexts/accounts.tsx`
- new: `e2e/cached-start.spec.ts`

## Do

1. Once the account list is known, read all snapshots in one go and fill `accountDataCache` and `accountOpenOrdersCache`. Convert them with the same `prepare` function as live data.
2. If a hook asks before this read has finished, Suspense waits for the read, then uses the snapshot or falls back to the network.
3. A snapshot never overwrites data that already came from the network.
4. Tell T18's module the age with `restoreLastChecked`. This does **not** confirm the data.
5. Live hooks must not call `useNetWorker()` before they have checked the cache, because it suspends until the worker has started. Await the worker inside the fetch and observe functions.

## Done when

- [e2e] Restarted with saved data while Horizon is in mode `hang` **and** the worker's script is held back by the test: balances still show. This proves that neither is needed.
- [perf] In the same setup, the median time between account name and balance is at most 100 ms.
- [e2e] Restarted with all servers down: balances and orders show with their age, send and trade are disabled, and no spinner is left after 15 s. After the servers return, the new balance shows without a reload.
- [e2e] If the network answers before the snapshot is read, the network's value stays.
- [e2e] First start with an empty database, a start with a broken one, and a testnet account all show balances from the network.
- [e2e] A custom server in the settings does not remove saved balances at startup.
