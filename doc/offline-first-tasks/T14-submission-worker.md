---
id: T14
title: Submit and check transactions in the worker
status: todo
needs: [T06, T09]
spec: ["6.2"]
meets: [A9, A3]
---

## Goal

Worker functions that submit with failover and find out what happened. The UI switches to them in T16, so nothing changes for users yet.

## Files

- new: `src/Workers/net-worker/submission.ts` and its test
- `src/Workers/net-worker.ts`: export it

Do not change `submitTransaction` in `stellar-network.ts`. T16 removes it.

## Contract

```ts
/** First attempt, with failover. "open" means the outcome is unclear, never an exception */
export function submitEnvelope(testnet: boolean, envelopeXdr: string): Promise<SubmissionCheck>
/** One round of checking. Sends the envelope again if it is still open and has not expired */
export function checkSubmission(entry: PendingSubmission): Promise<SubmissionCheck>
/** For PendingSubmission.ledger */
export function getLatestLedger(testnet: boolean): Promise<number>
```

`SubmissionCheck` and `PendingSubmission` come from T06.

## Do

- Wait up to 60 s per attempt.
- On a network error, send the **identical** envelope to the next server.
- A clear rejection of the very first attempt is `failed`. After any earlier attempt that may have arrived, `tx_bad_seq` and `tx_too_late` are `open`.
- `checkSubmission` uses one server for the whole round, and only one whose history reaches back to `entry.ledger`. Order: ledger time and account sequence first, **then** the hash. A `404` for the hash is an answer, not a failure.
- If every server answered and none reaches back far enough, return `unknown`. If they are unreachable, return `open`.
- On success, apply predicted updates with `handleSubmittedTransaction`, as today.

## Done when

Unit tests with a fake client cover: success, rejection, timeout then success on lookup, a network error followed by `tx_bad_seq`, 504, found but failed, a server that is behind, and the order of requests in a round.
