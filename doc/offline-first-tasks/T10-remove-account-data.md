---
id: T10
title: Delete cached data with the account
status: todo
needs: [T07]
spec: ["6.3 (life cycle)"]
meets: [A11]
---

## Goal

Removing an account deletes its cached data. The browser is asked to keep our storage.

## Files

- `src/App/contexts/accounts.tsx`: only `deleteAccount`
- `src/App/bootstrap/app-stage2.tsx`
- new: a small pure helper and its test

## Do

1. After the key is removed, call `deleteAccountData`. Skip testnet accounts, and skip it when another **mainnet** wallet entry has the same `accountID` (an account can be a co-signer entry, see `cosignerOf`).
2. Failing to delete cached data must not make removing the account fail. Report it with `trackError`.
3. Call `navigator.storage?.persist?.()` once at startup. It exists only in the UI, not in workers. Ignore the result.

## Done when

Unit tests cover the "still used by another entry" rule. The call is made in the running app, and nothing breaks where `navigator.storage` is missing.
