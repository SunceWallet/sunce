---
id: T07
title: Cache database module
status: done
needs: []
spec: ["6.3", "5"]
meets: [A5, A11]
---

## Goal

A tested IndexedDB module for the UI and the worker. Nothing uses it yet.

## Files

- new: `src/Generic/lib/cache-db.ts` and its test
- `package.json`, `package-lock.json`: add `idb`, and `fake-indexeddb` as a dev dependency

T00 adds the only other new dependency.

## Contract

```ts
export type SnapshotType = "account" | "offers"

export interface Snapshot<T = unknown> {
  type: SnapshotType
  accountID: string
  value: T // as sent by the server, before predicted updates
  fetchedAt: number // ms
  ledger: number
}

export interface StoredTransaction {
  hash: string
  pagingToken: string
  envelopeXdr: string // base64
  createdAt: string
  sourceAccount: string
  sourceAccountSequence: string
  /** This account's own effects. Missing until fetched successfully */
  effects?: Horizon.ServerApi.EffectRecord[]
}

export interface HistoryRange {
  newest?: string
  oldest?: string
  endReached: boolean
}

// Snapshots. Never reject: a broken or full database reads as empty and ignores writes
export function readSnapshots(type: SnapshotType, accountIDs: string[]): Promise<Snapshot[]>
export function saveSnapshot(snapshot: Snapshot): Promise<void> // ignores an older ledger

// History. Writes reject if they did not happen, so a caller never moves past a hole
export function readHistoryRange(accountID: string): Promise<HistoryRange>
export function readTransactions(accountID: string, options: { before?: string; limit: number }): Promise<StoredTransaction[]> // newest first
export function saveTransactions(accountID: string, transactions: StoredTransaction[], options?: { endReached?: boolean }): Promise<void>
export function saveTransactionEffects(accountID: string, pagingToken: string, effects: Horizon.ServerApi.EffectRecord[]): Promise<void>
export function clearHistory(accountID: string): Promise<void>

export function deleteAccountData(accountID: string): Promise<void> // everything above
```

## Do

- Database `sunce-cache`, tables `snapshots` and `transactions` as in spec 6.3. Mainnet only, so keys have no network.
- Zero-pad paging tokens in keys, so they sort as numbers. Return them unpadded.
- Write a page and `endReached` in one database transaction.
- Derive the range from the first and last key.
- Close the connection on `versionchange`, so another tab can upgrade.
- Store plain data only. `Asset` and `Big` objects do not survive storage.

## Done when

- [unit] With `fake-indexeddb`: order across tokens of different length, range, paging with `before`, an older ledger being ignored, `endReached`, effects added later, and deleting one of two accounts.
- [unit] An aborted `saveTransactions` rejects and leaves range and records unchanged.
- [unit] With IndexedDB missing, and with it failing on open: snapshot functions resolve, history writes reject.
- [unit] A second connection with a higher version can open while the first is in use.
