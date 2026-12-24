---
id: T16
title: Show the real outcome of a submission
status: todo
needs: [T13, T14]
spec: ["6.2"]
meets: [A9]
---

## Goal

After a timeout the user sees "Checking whether it went through", gets the real answer even after a restart, and is not led into paying twice.

## Files

- `src/Transaction/components/TransactionSender.tsx`, `src/Transaction/components/SubmissionProgress.tsx`
- `src/App/bootstrap/context.tsx`
- `src/Workers/net-worker/stellar-network.ts`: remove the old `submitTransaction`
- `i18n/locales/en/generic.json`
- new: `src/App/contexts/pendingSubmissions.tsx`, `src/Transaction/components/PendingSubmissionNotice.tsx`
- new: `e2e/submission.spec.ts`

## Do

1. A provider owns the open submissions. It loads saved ones at startup and checks them with `checkSubmission` every 5 s for 2 minutes, then once a minute. `applyCheck` decides when an outcome is final. Remove an entry once its outcome was shown.
2. `submitTransactionToHorizon` saves the entry **before** sending. If saving fails, continue and keep it in memory.
3. While the outcome is open, show the checking state. No retry button and no error message. The user may close the dialog, and checking continues.
4. Show open and just resolved submissions on the account screen. An `unknown` one can be dismissed.
5. Apply `newTransactionPolicy` in `TransactionSender.setTransaction`, which every flow passes through: "block" explains why and does not open the review, "warn" asks first.
6. Success and failure callbacks fire once, with the final outcome. Forms close or reset on them.

## Done when

- [check] `npm run check` passes. `grep -n submitTransaction src/Workers/net-worker/stellar-network.ts` finds nothing.
- [e2e] With all servers in `lose-replies` during the submission: the app shows the checking state, then success, and `submitted` has one applied payment. The same with a reload while checking, and with the dialog closed.
- [e2e] With all servers `down` from the moment of confirming: a second payment from this account is blocked, from another account it is not. After `advanceTime(120)` and the servers coming back, the app says it was not sent, a new payment works, and `submitted` has exactly one applied payment.
- [e2e] A payment that the ledger applies but that fails (`successful: false`) is reported as failed after `lose-replies`.
- [e2e] A 30-day transaction in the same situation leads to a warning, not a block.
- [e2e] Unchanged flows: a normal payment, a clear rejection, a multisig request, and an account protected by StellarGuard, each with the fake service recording what it received.

## Not here

StellarGuard, LOBSTR Vault and the multisig service submit on their own.
