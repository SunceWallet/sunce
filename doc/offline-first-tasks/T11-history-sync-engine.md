---
id: T11
title: History sync engine
status: todo
needs: [T05, T07]
spec: ["6.6", "3.2"]
meets: [A5, A6]
---

## Goal

Tested logic that keeps an account's saved history without holes. Not connected to the app yet.

## Files

- new: `src/Workers/net-worker/history-sync.ts`, `src/Workers/lib/memory-history-store.ts`, and their tests

## Contract

```ts
// The history functions of cache-db.ts, so either can be passed in
export type HistoryStore = Pick<
  typeof import("~Generic/lib/cache-db"),
  "readHistoryRange" | "readTransactions" | "saveTransactions" | "saveTransactionEffects" | "clearHistory"
>

export interface HistoryPage {
  transactions: StoredTransaction[]
  /** Only true when the client's isEndOfHistory confirmed it */
  endOfHistory: boolean
}

export function createHistorySync(deps: {
  store: HistoryStore
  fetchPage(accountID: string, options: { cursor?: string; limit: number; order: "asc" | "desc" }): Promise<HistoryPage>
}): {
  /** First time: newest page. Later: everything newer than the saved range. `until`: hash that must be included */
  syncNewer(accountID: string, until?: string): Promise<{ added: number; restarted: boolean }>
  /** One page older than the saved range */
  loadOlder(accountID: string): Promise<{ added: number; endReached: boolean }>
}

export function createMemoryHistoryStore(): HistoryStore
```

## Do

Follow spec 6.6. Points that are easy to miss:

- Pages of 50.
- Run one sync per account at a time. A second call joins or waits for the first.
- If `until` is missing after a sync, the server is behind: try again, up to 5 times.
- On `HistoryUnavailableError`, clear the account's history and start with the newest page. On any other error, change nothing.
- The memory store is for testnet, and for when the database cannot be used.

## Done when

- [unit] Against both stores: first sync, several newer pages, an interruption after page 1 of 3 followed by a restart, `until` arriving on the third try, a failed write, two calls at once, reaching the end, `HistoryUnavailableError`, and any other error.
- [unit] Each of these ends with the same check: the saved hashes are one unbroken part of the fake server's list.
- [unit] A test with a few hundred random sequences of new transactions, syncs, failures and restarts passes the same check. It prints its seed on failure.
