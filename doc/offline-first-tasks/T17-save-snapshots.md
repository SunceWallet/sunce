---
id: T17
title: Save balances and orders
status: todo
needs: [T07, T08, T15]
spec: ["6.3", "6.4", "7"]
meets: [A8, A1]
---

## Goal

The worker saves the latest account data and open orders of wallet accounts. Nothing reads them yet.

## Files

- `src/Workers/net-worker/stellar-network.ts`: account and offer fetches
- `src/App/contexts/accounts.tsx`
- new: `src/Workers/net-worker/snapshots.ts` and its test

## Contract

```ts
// Worker function. Only these accounts are saved
export function setWalletAccounts(mainnetAccountIDs: string[]): void
```

Snapshot values: `account` holds what `fetchAccountData` returns, including issued assets, **before** predicted updates. `offers` holds `Horizon.ServerApi.OfferRecord[]`.

## Do

1. Save after a successful fetch, with the `Latest-Ledger` of the reply. No ledger, no save.
2. Never save testnet data, other people's accounts, or results fetched with `skipIssuedAssets`.
3. Fetch the complete list of open orders, page by page. Today an update asks for one page of Horizon's default size and loses the rest. Check that the "older offers" button still makes sense, and remove it if not.
4. Drop an account from the list before its data is deleted (T10), so a late reply does not bring it back.

## Done when

- Unit tests cover the rules in "Do".
- In the running app, `sunce-cache` holds one account and one offers snapshot per mainnet account, and none for an asset issuer or a testnet account.
- After submitting a trustline change, the snapshot has the server's value, not the predicted one.
