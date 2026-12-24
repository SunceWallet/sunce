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
- new: `e2e/confirmed-data.spec.ts`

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

1. Feed `markChecked` from the worker's `subscribeToAccountChecks` (T15). Use the time of arrival in the UI, so all ages come from one clock.
2. `createTransaction` throws a translated error if `walletAccount.accountID` is not confirmed. This is the one place that enforces the rule.
3. `createTransaction` takes the signers for the 90 s or 30-day expiry from the account it fetches anyway, not from `options.accountData`.
4. Disable send, trade, swap, trustline, signer, data entry, order and account merge actions while unconfirmed, and give the reason. Receive and history stay available.
5. When the user opens a dialog with unconfirmed data while online, refresh it at once instead of waiting for the next check.

## Done when

- [unit] Confirmed just before 2 minutes and not at 2 minutes, not after `clearConfirmations`, not from `restoreLastChecked` alone, and separate per network.
- [unit] `createTransaction` rejects an unconfirmed account before any request, and takes the expiry from the fetched signers when they differ from the ones passed in.
- [e2e] All servers down, page clock moved on by 2 minutes (`page.clock`): each action listed in "Do" is disabled and has its reason as accessible text. Receive and history work. After the servers return, the actions are enabled within 10 s.
- [e2e] On a normal start, send is enabled within 1 s after the reply to the account request.
- [unit] Every new text key exists in `en`.
