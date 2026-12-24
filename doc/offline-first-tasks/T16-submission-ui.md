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

## Do

1. A provider owns the open submissions. It loads saved ones at startup and checks them with `checkSubmission` every 5 s for 2 minutes, then once a minute. `applyCheck` decides when an outcome is final. Remove an entry once its outcome was shown.
2. `submitTransactionToHorizon` saves the entry **before** sending. If saving fails, continue and keep it in memory.
3. While the outcome is open, show the checking state. No retry button and no error message. The user may close the dialog, and checking continues.
4. Show open and just resolved submissions on the account screen. An `unknown` one can be dismissed.
5. Apply `newTransactionPolicy` in `TransactionSender.setTransaction`, which every flow passes through: "block" explains why and does not open the review, "warn" asks first.
6. Success and failure callbacks fire once, with the final outcome. Forms close or reset on them.

## Done when

- `npm test` passes.
- In the running app on testnet, with the response of the submit request blocked after it was sent: the app shows "Checking…", then success. The same after reloading during the check.
- With all requests blocked from the start, a 90 s transaction ends as "not sent" after its expiry, once the network returns. A new payment is possible only then.
- A normal payment, a multisig request and a third-party protected account work as before.

## Not here

StellarGuard, LOBSTR Vault and the multisig service submit on their own.
