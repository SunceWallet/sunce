---
id: T10
title: Delete cached data with the account
status: done
needs: [T00, T07]
spec: ["6.3 (life cycle)"]
meets: [A11]
---

## Goal

Removing an account deletes its cached data. The browser is asked to keep our storage.

## Files

- `src/App/contexts/accounts.tsx`: only `deleteAccount`
- `src/App/bootstrap/app-stage2.tsx`
- new: a small pure helper and its test
- new: `e2e/remove-account.spec.ts`

## Do

1. After the key is removed, call `deleteAccountData`. Skip testnet accounts, and skip it when another **mainnet** wallet entry has the same `accountID` (an account can be a co-signer entry, see `cosignerOf`).
2. Failing to delete cached data must not make removing the account fail. Report it with `trackError`.
3. Call `navigator.storage?.persist?.()` once at startup. It exists only in the UI, not in workers. Ignore the result.

## Done when

- [unit] The rule for "still used": another mainnet entry, a co-signer entry, only a testnet entry, no other entry.
- [unit] `deleteAccount` resolves and the account is gone from the list when `deleteAccountData` rejects.
- [e2e] With records for two accounts written to `sunce-cache` by the test: removing one account in the UI deletes only its records.
- [e2e] The app starts and shows accounts with `navigator.storage` removed. With it present, `persist` is called once.
