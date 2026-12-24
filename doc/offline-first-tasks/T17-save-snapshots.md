---
id: T17
title: Save balances and orders
status: todo
needs: [H01, T07, T08, T15]
spec: ["6.3", "6.4", "7"]
meets: [A8, A1]
---

## Goal

The worker saves the latest account data and open orders of wallet accounts. Nothing reads them yet.

## Files

- `src/Workers/net-worker/stellar-network.ts`: account and offer fetches
- `src/App/contexts/accounts.tsx`
- new: `src/Workers/net-worker/snapshots.ts` and its test
- new: `e2e/save-snapshots.spec.ts`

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

- [unit] Nothing is saved without a ledger, for testnet, for accounts outside the wallet, with `skipIssuedAssets`, or after an account was dropped from the list.
- [unit] All pages of open orders are fetched and saved as one list.
- [e2e] With two mainnet accounts, one testnet account and an asset from another issuer on screen, `sunce-cache` holds exactly 4 snapshots.
- [e2e] With 25 open orders, all 25 are in the snapshot, and still listed after an update.
- [e2e] After a trustline is added while account requests are held back, the screen shows it and the snapshot does not. After releasing them, both do.
