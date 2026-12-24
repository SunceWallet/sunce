---
id: T13
title: Remove direct Horizon access from the UI
status: todo
needs: [T09]
spec: ["6.1 (what moves to it)"]
meets: [A3]
---

## Goal

Sending, trading and signing in work when the first server is down. No UI code talks to Horizon itself.

## Files

- `src/Generic/lib/transaction.ts` (`accountExists`, `createPaymentOperation`, options of `createTransaction`), `src/Generic/hooks/stellar.ts` (`useHorizon`, `fetchWebAuthData`), `src/Generic/lib/stellar.ts` (`getHorizonURL`)
- `src/Workers/net-worker/sep-10.ts`
- `src/Transaction/components/TransactionSender.tsx`, and every component with a `horizon` prop: find them with `grep -rln "horizon" src`. About 20 files in Account, AccountSettings, Assets, ManageSigners, Payment, Trading, TransactionRequest and TransferService
- the two stories in `src/TransactionReview/stories/`, if they no longer compile
- new: `e2e/send.spec.ts`

## Do

1. Replace the four direct calls with worker calls:
   - `accountExists`: `fetchAccountData(testnet, id, priority, true)` returns `null` for a missing account. Any other failure must still throw. Mistaking an error for "missing" would turn a payment into a `createAccount`.
   - `loadAccount` in `TransactionRequestContent.tsx`, for the sequence number
   - the refresh after saving in `DataEntriesDialog.tsx`
   - `new Horizon.Server` in `useWithdrawalState.ts`
2. `fetchWebAuthData` in the worker needs a `Horizon.Server`. Create it inside `horizonClient.withServer`.
3. Remove the `horizon` props and render function arguments, then `useHorizon`.

Apart from step 1, this is mechanical. Do not change behaviour.

## Done when

- [check] `grep -rn "new Horizon.Server" src` finds only `sep-10.ts` and stories. `grep -rnE "horizon=|useHorizon\(" src` finds nothing outside stories.
- [check] `npm run check` passes.
- [unit] `createPaymentOperation`: existing account gives a payment, missing account a `createAccount`, and a failed request throws.
- [unit] Fetching web auth data tries the next server when the first fails.
- [e2e] A payment to an existing account, a payment to a new account, a trade, a data entry and a SEP-7 link (`?uri=…`) each reach the review dialog while `sdf` is `down`. Submission itself uses the preferred server until T16, so the test brings `sdf` back before confirming. `submitted` then has the expected operations.
