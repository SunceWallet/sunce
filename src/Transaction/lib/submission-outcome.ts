import { TxSubmissionResponse } from "~Generic/lib/horizonErrors"

const CONFIRMATION_INTERVAL = 10_000
const SHORT_LIFETIME = 2 * 60_000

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
  | { type: "failed"; response: TxSubmissionResponse }
  | { type: "cannot-apply" }
  | { type: "open" }
  | { type: "unknown" } // no server reaches back far enough

/** What one server said. Account and ledger must be read before the hash lookup */
export interface Observation {
  accountSequence: string
  ledgerClosedAt: number // unix seconds
  transaction: { successful: boolean; response: TxSubmissionResponse } | null
}

export function decideOutcome(entry: PendingSubmission, observation: Observation): SubmissionCheck {
  const { accountSequence, ledgerClosedAt, transaction } = observation

  if (transaction) {
    return transaction.successful ? { type: "succeeded" } : { type: "failed", response: transaction.response }
  }

  // A ledger that closes in the very second of the expiry may still include the transaction
  const isExpired = entry.expiresAt !== null && ledgerClosedAt > entry.expiresAt
  const isSequenceUsed = BigInt(accountSequence) >= BigInt(entry.sequence)
  return { type: isExpired || isSequenceUsed ? "cannot-apply" : "open" }
}

/** Requires two "cannot-apply" checks at least 10 s apart, as one URL may be served by several machines */
export function applyCheck(
  entry: PendingSubmission,
  check: SubmissionCheck,
  now: number
): { entry: PendingSubmission; outcome?: Exclude<SubmissionCheck, { type: "open" }> } {
  if (check.type === "open") {
    return { entry: { ...entry, cannotApplySince: undefined } }
  }

  if (check.type === "cannot-apply") {
    // Starts over if the device clock was set back
    const since = Math.min(entry.cannotApplySince ?? now, now)
    if (now - since < CONFIRMATION_INTERVAL) {
      return { entry: { ...entry, cannotApplySince: since } }
    }
  }

  return { entry, outcome: check }
}

/** "block" while a short-lived transaction is open, "warn" for longer or no expiry */
export function newTransactionPolicy(
  entries: PendingSubmission[],
  accountID: string,
  testnet: boolean
): "allow" | "warn" | "block" {
  const open = entries.filter(entry => entry.accountID === accountID && entry.testnet === testnet)
  const isShortLived = ({ expiresAt, submittedAt }: PendingSubmission) =>
    expiresAt !== null && expiresAt * 1000 - submittedAt <= SHORT_LIFETIME

  return open.some(isShortLived) ? "block" : open.length > 0 ? "warn" : "allow"
}
