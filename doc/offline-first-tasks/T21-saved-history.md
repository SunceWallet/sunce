---
id: T21
title: Show and sync saved history
status: done
needs: [T11, T20]
spec: ["6.6", "6.3"]
meets: [A1, A4, A5, A6]
---

## Goal

Transaction history comes from the store first. Only missing transactions are downloaded.

## Files

- `src/Generic/hooks/stellar-subscriptions.ts`: transaction hooks
- `src/Generic/hooks/useFilteredTransactions.ts`
- `src/Workers/net-worker/stellar-network.ts`: `subscribeToAccountTransactions`, `fetchTransactionEffects`
- `src/Workers/net-worker.ts`
- new: `e2e/saved-history.spec.ts`

## Do

1. Create the sync engine (T11) in the worker, with the client (T05) as `fetchPage`. Mainnet uses the database, testnet the memory store. If a database write fails, fall back to memory for the rest of the session.
2. `useLiveRecentTransactions` shows the newest saved transactions at once, also offline, then starts `syncNewer`.
3. `useOlderTransactions` reads older ones from the store, and calls `loadOlder` only when the store has no more.
4. New effects no longer deliver transactions. They call `syncNewer` with the transaction they belong to.
5. Save effects of path payments only after a successful fetch, filtered to this account. Without them the app shows an estimate, as today, and tries again the next time.
6. Keep calling `removeStaleOptimisticUpdates` for fetched transactions.
7. Keep the exported types `DecodedTransactionResponse` and `TransactionHistory`, and drop fields nobody uses.

## Done when

- [e2e] After a restart and opening the same account again, `requests` holds no history page that contains only saved transactions, and no repeated effects request.
- [e2e] Offline after a restart, all 120 transactions loaded before can be scrolled, and a path payment shows its exact amount.
- [e2e] 130 transactions added while the app is closed: afterwards the hashes in `sunce-cache` equal the fake server's list, in order. The same if `sdf` fails after the first page.
- [e2e] With only `lobstr` up, scrolling back does not mark the history as complete, and nothing before its cut-off is skipped. After `sdf` returns, scrolling reaches the first transaction.
- [e2e] If effects of a path payment fail to load, the estimate shows, and the exact amount after the next opening.
- [e2e] Testnet history scrolls as before, and `sunce-cache` has no record of it.
- [e2e] With IndexedDB removed from the browser context, history still works.
