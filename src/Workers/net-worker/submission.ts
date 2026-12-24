import { Networks, Transaction } from "@stellar/stellar-sdk"
import { resolveHorizonEndpointURL } from "~Generic/lib/horizon-servers"
import { TxSubmissionResponse } from "~Generic/lib/horizonErrors"
import { applyTimeout } from "~Generic/lib/promise"
import { decideOutcome, PendingSubmission, SubmissionCheck } from "~Transaction/lib/submission-outcome"
import { horizonClient } from "../lib/horizon-client"
import { handleSubmittedTransaction } from "./optimistic-updates/index"

// Horizon answers once the transaction is in a ledger
const SUBMISSION_TIMEOUT = 60_000
const LOOKUP_TIMEOUT = 5000

function post(server: string, envelopeXdr: string) {
  const url = String(resolveHorizonEndpointURL(server, "transactions"))
  return fetch(url, { method: "POST", body: new URLSearchParams({ tx: envelopeXdr }) })
}

function predictChanges(testnet: boolean, envelopeXdr: string) {
  try {
    handleSubmittedTransaction(testnet, new Transaction(envelopeXdr, testnet ? Networks.TESTNET : Networks.PUBLIC))
  } catch (error) {
    // Must not hide that the transaction succeeded. The next refresh shows the changes
  }
}

/**
 * Rejects if another server should be asked. All of them get the identical envelope, which the network applies at most
 * once. `history.mayHaveArrived`: whether an earlier attempt could have reached the network.
 */
async function send(
  testnet: boolean,
  server: string,
  envelopeXdr: string,
  history: { mayHaveArrived: boolean }
): Promise<SubmissionCheck> {
  let answer: Response | undefined

  try {
    answer = await applyTimeout(post(server, envelopeXdr), SUBMISSION_TIMEOUT, () => undefined)
  } catch (error) {
    history.mayHaveArrived = true
    throw error
  }

  if (!answer || answer.status === 504) {
    // It has arrived, but was not in a ledger yet
    return { type: "open" }
  }
  if (answer.status === 429 || answer.status >= 500) {
    history.mayHaveArrived = history.mayHaveArrived || answer.status !== 429
    throw Object.assign(Error(`Submission failed with status ${answer.status}`), { status: answer.status })
  }

  const response: TxSubmissionResponse = { data: await answer.json(), status: answer.status }

  if (answer.ok) {
    predictChanges(testnet, envelopeXdr)
    return { type: "succeeded" }
  }
  // After an earlier attempt, a rejection may only mean that this one was faster, or it can still be applied.
  // Except for "tx_failed", which comes from the ledger
  const isFinal = !history.mayHaveArrived || response.data?.extras?.result_codes?.transaction === "tx_failed"
  return isFinal ? { type: "failed", response } : { type: "open" }
}

/** First attempt, with failover. "open" means the outcome is unclear, never an exception */
export async function submitEnvelope(testnet: boolean, envelopeXdr: string): Promise<SubmissionCheck> {
  const history = { mayHaveArrived: false }

  try {
    return await horizonClient.withServer(testnet, server => send(testnet, server, envelopeXdr, history))
  } catch (error) {
    return { type: "open" }
  }
}

/** Resolves to `null` for a 404, which is an answer. Anything else unexpected rejects */
async function lookUp(server: string, path: string): Promise<any> {
  const response = await applyTimeout<Response, never>(fetch(String(resolveHorizonEndpointURL(server, path))), LOOKUP_TIMEOUT)

  if (!response.ok && response.status !== 404) {
    throw Error(`Request to ${path} failed with status ${response.status}`)
  }
  return response.ok ? response.json() : null
}

/** Horizon has only the raw result of a failed transaction, but explains it when it is sent once more */
async function explainFailure(server: string, envelopeXdr: string): Promise<TxSubmissionResponse> {
  try {
    const answer = await applyTimeout<Response, never>(post(server, envelopeXdr), LOOKUP_TIMEOUT)
    const data = await answer.json()
    if (data.extras.result_codes) {
      return { data, status: answer.status }
    }
  } catch (error) {
    // That it failed is known anyway
  }
  return { data: { extras: { result_codes: { transaction: "tx_failed" } } }, status: 400 }
}

/** One round of checking. Sends the envelope again if it is still open and has not expired */
export async function checkSubmission(entry: PendingSubmission): Promise<SubmissionCheck> {
  const { envelopeXdr, testnet } = entry
  let server: string

  try {
    const cursor = String(BigInt(entry.ledger) * BigInt(2 ** 32))
    server = await horizonClient.pickServer(testnet, cursor)
  } catch (error) {
    return { type: (error as Error).name === "HistoryUnavailableError" ? "unknown" : "open" }
  }

  try {
    // One after the other, and the hash last. Otherwise the transaction could be applied after the hash was looked up,
    // and then seem impossible to apply because its sequence number is used
    const { latestLedgerClosedAt } = await horizonClient.getServerInfo(server, 0)
    const account = await lookUp(server, `accounts/${entry.sourceAccount}`)
    const record = await lookUp(server, `transactions/${entry.hash}`)

    if (record?.successful === false) {
      return { type: "failed", response: await explainFailure(server, envelopeXdr) }
    }

    const check = decideOutcome(entry, {
      // A missing account proves nothing, as this server may be behind
      accountSequence: account ? account.sequence : "0",
      ledgerClosedAt: latestLedgerClosedAt,
      transaction: record && { successful: true, response: { data: record, status: 200 } }
    })

    if (check.type === "succeeded") {
      predictChanges(testnet, envelopeXdr)
    }
    return check.type === "open" ? await send(testnet, server, envelopeXdr, { mayHaveArrived: true }) : check
  } catch (error) {
    // The next round asks another server
    horizonClient.reportResult(server, false)
    return { type: "open" }
  }
}

/** For PendingSubmission.ledger */
export async function getLatestLedger(testnet: boolean): Promise<number> {
  const known = horizonClient.latestLedger(testnet)
  if (known) {
    return known
  }
  const { response } = await horizonClient.request(testnet, "")
  return (await response.json()).history_latest_ledger
}
