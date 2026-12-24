import React from "react"
import { Transaction } from "@stellar/stellar-sdk"
import { delay } from "~Generic/lib/promise"
import { applyCheck, PendingSubmission, SubmissionCheck } from "~Transaction/lib/submission-outcome"
import {
  readPendingSubmissions,
  removePendingSubmission,
  savePendingSubmission
} from "~Transaction/lib/pending-submissions"
import { workers } from "~Workers/worker-controller"
import { Account, AccountsContext } from "./accounts"

const FREQUENT_CHECKS_DURATION = 2 * 60_000

export type SubmissionOutcome = Exclude<SubmissionCheck, { type: "open" }>

export interface Submission {
  entry: PendingSubmission
  /** The first attempt left it open whether the transaction went through */
  isChecking: boolean
  outcome?: SubmissionOutcome
}

export interface PendingSubmissionsContextType {
  /** Until dismissed, also those with an outcome */
  submissions: Submission[]
  /** To be called once the user has seen the outcome */
  dismiss(hash: string): void
  /** Resolves with the final outcome, which can take minutes. Rejects only if nothing has been sent */
  submit(account: Account, transaction: Transaction): Promise<{ outcome: SubmissionOutcome; wasChecked: boolean }>
}

export const PendingSubmissionsContext = React.createContext<PendingSubmissionsContextType>({
  submissions: [],
  dismiss: () => undefined,
  submit: () => Promise.reject(new Error("PendingSubmissionsProvider not yet ready."))
})

export function PendingSubmissionsProvider(props: { children: React.ReactNode }) {
  const { accounts, initialized } = React.useContext(AccountsContext)
  const [submissions, setSubmissions] = React.useState<Submission[]>(() =>
    readPendingSubmissions().map(entry => ({ entry, isChecking: true }))
  )
  const dismissed = React.useRef(new Set<string>())

  const update = React.useCallback((hash: string, change: Partial<Submission>) => {
    setSubmissions(prev =>
      prev.map(submission => (submission.entry.hash === hash ? { ...submission, ...change } : submission))
    )
  }, [])

  const dismiss = React.useCallback((hash: string) => {
    dismissed.current.add(hash)
    removePendingSubmission(hash)
    setSubmissions(prev => prev.filter(({ entry }) => entry.hash !== hash))
  }, [])

  const waitForOutcome = React.useCallback(
    async (initialEntry: PendingSubmission): Promise<SubmissionOutcome> => {
      const { netWorker } = await workers
      const startedAt = Date.now()
      let entry = initialEntry

      while (true) {
        const check = await netWorker.checkSubmission(entry).catch((): SubmissionCheck => ({ type: "open" }))
        const result = applyCheck(entry, check, Date.now())
        entry = result.entry

        if (dismissed.current.has(entry.hash)) {
          // Its account has been removed
          return { type: "unknown" }
        }
        if (result.outcome) {
          update(entry.hash, { outcome: result.outcome })
          return result.outcome
        }
        savePendingSubmission(entry)
        const isFrequent = entry.cannotApplySince || Date.now() - startedAt < FREQUENT_CHECKS_DURATION
        await delay(isFrequent ? 5000 : 60_000)
      }
    },
    [update]
  )

  React.useEffect(() => {
    // Those from before a restart
    readPendingSubmissions().forEach(waitForOutcome)
  }, [waitForOutcome])

  React.useEffect(() => {
    // No accounts at all may also mean that they could not be loaded
    if (!initialized || accounts.length === 0) return

    // The ID of a removed account can be given to a new one, which must not be blocked
    submissions
      .filter(({ entry }) => !accounts.some(({ id, testnet }) => id === entry.accountID && testnet === entry.testnet))
      .forEach(({ entry }) => dismiss(entry.hash))
  }, [accounts, dismiss, initialized, submissions])

  const submit = React.useCallback(
    async (account: Account, transaction: Transaction) => {
      const { netWorker } = await workers
      const maxTime = Number(transaction.timeBounds?.maxTime || 0)
      const entry: PendingSubmission = {
        hash: transaction.hash().toString("hex"),
        envelopeXdr: transaction.toEnvelope().toXDR("base64"),
        accountID: account.id,
        testnet: account.testnet,
        sourceAccount: transaction.source,
        sequence: transaction.sequence,
        expiresAt: maxTime || null,
        ledger: await netWorker.getLatestLedger(account.testnet),
        submittedAt: Date.now()
      }

      // Before sending, so that it is known after a crash. If it cannot be saved, it is tracked until the app closes
      savePendingSubmission(entry)
      dismissed.current.delete(entry.hash)
      setSubmissions(prev => [...prev.filter(({ entry: { hash } }) => hash !== entry.hash), { entry, isChecking: false }])

      const check = await netWorker
        .submitEnvelope(entry.testnet, entry.envelopeXdr)
        .catch((): SubmissionCheck => ({ type: "open" }))

      if (check.type === "open") {
        update(entry.hash, { isChecking: true })
        return { outcome: await waitForOutcome(entry), wasChecked: true }
      }
      update(entry.hash, { outcome: check })
      return { outcome: check, wasChecked: false }
    },
    [update, waitForOutcome]
  )

  const contextValue = React.useMemo(() => ({ dismiss, submissions, submit }), [dismiss, submissions, submit])

  return <PendingSubmissionsContext.Provider value={contextValue}>{props.children}</PendingSubmissionsContext.Provider>
}
