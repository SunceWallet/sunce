---
id: T06
title: Submission outcome rules and storage
status: todo
needs: []
spec: ["6.2"]
meets: [A9]
---

## Goal

Tested logic that decides what happened to a submitted transaction, and remembers open submissions across restarts. No network code, no UI.

## Files

- new: `src/Transaction/lib/submission-outcome.ts`, `src/Transaction/lib/pending-submissions.ts`, and their tests

## Contract

```ts
// submission-outcome.ts
export interface PendingSubmission {
  hash: string
  envelopeXdr: string
  accountID: string // wallet account
  testnet: boolean
  sourceAccount: string
  sequence: string
  expiresAt: number | null // unix seconds, null = no expiry
  ledger: number // latest ledger when submitted
  submittedAt: number // ms
  cannotApplySince?: number // ms, first of two required results
}

export type SubmissionCheck =
  | { type: "succeeded" }
  | { type: "failed"; response: TxSubmissionResponse } // TxSubmissionResponse: ~Generic/lib/horizonErrors
  | { type: "cannot-apply" }
  | { type: "open" }
  | { type: "unknown" } // no server reaches back far enough

/** What one server said. Account and ledger must be read before the hash lookup */
export interface Observation {
  accountSequence: string
  ledgerClosedAt: number // unix seconds
  transaction: { successful: boolean; response: TxSubmissionResponse } | null
}

export function decideOutcome(entry: PendingSubmission, observation: Observation): SubmissionCheck

/** Requires two "cannot-apply" checks at least 10 s apart */
export function applyCheck(
  entry: PendingSubmission,
  check: SubmissionCheck,
  now: number
): { entry: PendingSubmission; outcome?: Exclude<SubmissionCheck, { type: "open" }> }

/** "block" while a short-lived transaction is open, "warn" for longer or no expiry */
export function newTransactionPolicy(entries: PendingSubmission[], accountID: string, testnet: boolean): "allow" | "warn" | "block"

// pending-submissions.ts — localStorage key "sunce:pending-submissions"
export function readPendingSubmissions(): PendingSubmission[]
/** Returns false if it could not be saved. Never throws */
export function savePendingSubmission(entry: PendingSubmission): boolean
export function removePendingSubmission(hash: string): void
```

## Do

- Implement the outcome table in spec 6.2.
- Compare sequence numbers with `BigInt` or `big.js`, never as floats.
- Short-lived means at most 2 minutes between submission and expiry. The app uses 90 s.
- Treat broken `localStorage` content as empty.

## Done when

- [unit] One test per row of the outcome table in spec 6.2.
- [unit] One second and one sequence number on each side of both limits, no expiry, and sequence numbers above 2^53.
- [unit] `applyCheck`: two "cannot-apply" checks 9 s apart give no outcome, 10 s apart do, and an "open" check in between starts over.
- [unit] Storage: save, read, remove, broken content, and a full `localStorage` returning `false`.
- [unit] `newTransactionPolicy`: all three results, another account, and the same account on the other network.
