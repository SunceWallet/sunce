---
id: T18
title: Build transactions only from confirmed data
status: todo
needs: [T13, T15]
spec: ["6.5"]
meets: [A10]
---

## Goal

The app cannot build a transaction from account data that was not checked in the last 2 minutes.

## Files

- `src/Generic/lib/transaction.ts`: `createTransaction`
- `src/Account/components/AccountActions.tsx`, `AccountContextMenu.tsx` and the submit buttons of dialogs that call `createTransaction`
- `src/Generic/lib/errors.ts`, `i18n/locales/en/*.json`
- new: `src/Generic/lib/confirmed-accounts.ts` and its test, `src/Generic/hooks/useAccountStatus.ts`

## Contract

```ts
// confirmed-accounts.ts
export function markChecked(testnet: boolean, accountID: string, checkedAt: number): void
/** Age from a saved snapshot. Does not confirm. Used by T20 */
export function restoreLastChecked(testnet: boolean, accountID: string, checkedAt: number): void
/** On app:resume */
export function clearConfirmations(): void
export function isConfirmed(testnet: boolean, accountID: string, now?: number): boolean
export function lastChecked(testnet: boolean, accountID: string): number | undefined

// useAccountStatus.ts — re-renders when either value changes, including when the 2 minutes run out
export function useAccountStatus(accountID: string, testnet: boolean): { confirmed: boolean; lastChecked?: number }
```

## Do

1. Feed `markChecked` from the worker's `subscribeToAccountChecks` (T15).
2. `createTransaction` throws a translated error if `walletAccount.accountID` is not confirmed. This is the one place that enforces the rule.
3. `createTransaction` takes the signers for the 90 s or 30-day expiry from the account it fetches anyway, not from `options.accountData`.
4. Disable send, trade, swap, trustline, signer, data entry, order and account merge actions while unconfirmed, and give the reason. Receive and history stay available.
5. When the user opens a dialog with unconfirmed data while online, refresh it at once instead of waiting for the next check.

## Done when

- Unit tests cover the 2 minute limit, resume, and restored ages not confirming anything.
- Unit test: `createTransaction` refuses an unconfirmed account and uses the fetched signers.
- In the running app, blocking all requests disables the actions within 2 minutes with a reason. Unblocking enables them.
- With a working network, no action is noticeably delayed.
