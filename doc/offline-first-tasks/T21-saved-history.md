---
id: T21
title: Show and sync saved history
status: todo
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

## Do

1. Create the sync engine (T11) in the worker, with the client (T05) as `fetchPage`. Mainnet uses the database, testnet the memory store. If a database write fails, fall back to memory for the rest of the session.
2. `useLiveRecentTransactions` shows the newest saved transactions at once, also offline, then starts `syncNewer`.
3. `useOlderTransactions` reads older ones from the store, and calls `loadOlder` only when the store has no more.
4. New effects no longer deliver transactions. They call `syncNewer` with the transaction they belong to.
5. Save effects of path payments only after a successful fetch, filtered to this account. Without them the app shows an estimate, as today, and tries again the next time.
6. Keep calling `removeStaleOptimisticUpdates` for fetched transactions.
7. Keep the exported types `DecodedTransactionResponse` and `TransactionHistory`, and drop fields nobody uses.

## Done when

- In the running app, opening an account a second time, also after a restart, downloads no transaction again except where pages overlap.
- Offline, all history loaded before can be scrolled, including path payment amounts.
- With the app closed during more than 50 new transactions, the list has no hole afterwards. Compare the hashes with Horizon.
- With only LOBSTR reachable, scrolling back never marks the history as complete. After SDF returns, it continues.
- Testnet history works as before and leaves nothing in the database.
