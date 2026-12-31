import { TFunction } from "i18next"
import React from "react"
import { Translation } from "react-i18next"
import { Transaction } from "@stellar/stellar-sdk"
import Zoom from "@material-ui/core/Zoom"
import { Account } from "~App/contexts/accounts"
import { PendingSubmissionsContext, PendingSubmissionsContextType } from "~App/contexts/pendingSubmissions"
import { SettingsContext, SettingsContextType } from "~App/contexts/settings"
import { ActionButton, CloseButton, ConfirmDialog } from "~Generic/components/DialogActions"
import { useIsMobile } from "~Generic/hooks/userinterface"
import { CustomError, isWrongPasswordError, getErrorTranslation } from "~Generic/lib/errors"
import { explainSubmissionErrorResponse, TxSubmissionResponse } from "~Generic/lib/horizonErrors"
import { resolveMultiSignatureCoordinator } from "~Generic/lib/multisig-discovery"
import { MultisigTransactionResponse } from "~Generic/lib/multisig-service"
import { hasSigned, requiresRemoteSignatures, signTransaction } from "~Generic/lib/transaction"
import {
  isThirdPartyProtected,
  submitTransactionToThirdPartyService,
  ThirdPartySecurityService
} from "~Generic/lib/third-party-security"
import { workers } from "~Workers/worker-controller"
import { ReviewFormValues } from "~TransactionReview/components/ReviewForm"
import TransactionReviewDialog from "~TransactionReview/components/TransactionReviewDialog"
import { newTransactionPolicy } from "../lib/submission-outcome"
import { explainOutcome } from "./PendingSubmissionNotice"
import SubmissionProgress, { SubmissionType } from "./SubmissionProgress"
import { PaymentSummary } from "~Generic/lib/paymentSummary"

type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>

// Had issues with react-storybook vs electron build
type Timer = any

function ConditionalSubmissionProgress(props: {
  checking: boolean
  onClose: () => void
  onRetry: () => Promise<void>
  promise: Promise<any> | null
  type: SubmissionType
}) {
  const isSmallScreen = useIsMobile()

  const outerStyle: React.CSSProperties = {
    position: "relative",
    display: props.promise ? "flex" : "none",
    width: "100%",
    height: "100%",
    alignItems: "center",
    background: "#fcfcfc",
    flexGrow: 1,
    justifyContent: "center",
    marginBottom: isSmallScreen ? undefined : 24,
    marginTop: isSmallScreen ? undefined : 24
  }
  const innerStyle: React.CSSProperties = {
    display: "flex",
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center"
  }
  return (
    <div style={outerStyle}>
      <Zoom in={Boolean(props.promise)}>
        <div style={innerStyle}>
          {props.promise ? (
            <SubmissionProgress
              checking={props.checking}
              onClose={props.onClose}
              onRetry={props.onRetry}
              promise={props.promise}
              type={props.type}
            />
          ) : null}
        </div>
      </Zoom>
    </div>
  )
}

export type SendTransaction = (
  transaction: Transaction,
  signatureRequest?: MultisigTransactionResponse | null,
  paymentSummary?: PaymentSummary,
  paymentSummaryIsEstimated?: boolean
) => Promise<any>

interface RenderFunctionProps {
  sendTransaction: SendTransaction
}

interface Props {
  account: Account
  completionCallbackDelay?: number
  forceClose?: boolean
  pendingSubmissions: PendingSubmissionsContextType
  settings: SettingsContextType
  t: TFunction
  children: (props: RenderFunctionProps) => React.ReactNode
  onCloseTransactionDialog?: () => void
  onSubmissionCompleted?: (transaction: Transaction) => void
  onSubmissionFailure?: (error: Error, transaction: Transaction) => void
}

interface State {
  confirmationDialogOpen: boolean
  /** Asks about an earlier transaction that is still open. Without `onContinue` there is no way around it */
  openSubmissionDialog: { onClose: () => void; onContinue?: () => void } | null
  passwordError: Error | null
  signatureRequest: MultisigTransactionResponse | null
  submissionStatus: "before" | "pending" | "fulfilled" | "rejected"
  submissionType: SubmissionType
  submissionPromise: Promise<any> | null
  submissionSuccessCallbacks: (() => void)[]
  submissionClosedCallbacks: (() => void)[]
  signedTransaction: Transaction | null
  unsignedTransaction: Transaction | null
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
}

class TransactionSender extends React.Component<Props, State> {
  state: State = {
    confirmationDialogOpen: false,
    openSubmissionDialog: null,
    passwordError: null,
    signatureRequest: null,
    submissionStatus: "before",
    submissionType: SubmissionType.default,
    submissionPromise: null,
    submissionSuccessCallbacks: [],
    submissionClosedCallbacks: [],
    signedTransaction: null,
    unsignedTransaction: null
  }

  submissionTimeouts: Timer[] = []
  isUnmounted = false

  componentWillUnmount() {
    this.isUnmounted = true
    for (const timeout of this.submissionTimeouts) {
      clearTimeout(timeout)
    }
  }

  setTransaction = (
    transaction: Transaction,
    signatureRequest: MultisigTransactionResponse | null = null,
    paymentSummary?: PaymentSummary,
    paymentSummaryIsEstimated?: boolean
  ): Promise<any> => {
    const { account, pendingSubmissions } = this.props
    const openEntries = pendingSubmissions.submissions.filter(({ outcome }) => !outcome).map(({ entry }) => entry)
    const policy = newTransactionPolicy(openEntries, account.id, account.testnet)
    const review = () =>
      this.reviewTransaction(transaction, signatureRequest, paymentSummary, paymentSummaryIsEstimated)

    if (policy === "allow") {
      return review()
    }
    return new Promise((resolve, reject) => {
      const close = () => this.setState({ openSubmissionDialog: null })
      this.setState({
        openSubmissionDialog: {
          onClose: () => {
            close()
            this.props.onCloseTransactionDialog?.()
            reject()
          },
          onContinue:
            policy === "warn"
              ? () => {
                  close()
                  review().then(resolve, reject)
                }
              : undefined
        }
      })
    })
  }

  reviewTransaction = (
    transaction: Transaction,
    signatureRequest: MultisigTransactionResponse | null,
    paymentSummary?: PaymentSummary,
    paymentSummaryIsEstimated?: boolean
  ) => {
    this.setState({
      confirmationDialogOpen: true,
      signatureRequest,
      unsignedTransaction: transaction,
      paymentSummary,
      paymentSummaryIsEstimated
    })
    return new Promise((resolve, reject) => {
      this.setState(state => ({
        submissionSuccessCallbacks: [...state.submissionSuccessCallbacks, resolve as () => void],
        submissionClosedCallbacks: [...state.submissionClosedCallbacks, reject as () => void]
      }))
    })
  }

  triggerSubmissionSuccessCallbacks = () => {
    const callbacks = this.state.submissionSuccessCallbacks
    this.setState({ submissionSuccessCallbacks: [] })

    for (const callback of callbacks) {
      callback()
    }
  }

  triggerSubmissionClosedCallbacks = () => {
    const callbacks = this.state.submissionClosedCallbacks
    this.setState({ submissionClosedCallbacks: [] })

    for (const callback of callbacks) {
      callback()
    }
  }

  /** Of the transaction in the dialog, if it was sent to Horizon and has no outcome yet */
  getOpenSubmission = () => {
    const hash = this.state.signedTransaction?.hash().toString("hex")
    return this.state.submissionPromise
      ? this.props.pendingSubmissions.submissions.find(({ entry, outcome }) => entry.hash === hash && !outcome)
      : undefined
  }

  /** The submission goes on. Its callbacks wait for the outcome, and the dialog is free for another transaction */
  closeWhileOpen = () => {
    const { submissionClosedCallbacks, submissionPromise, submissionSuccessCallbacks } = this.state
    this.setState({
      confirmationDialogOpen: false,
      submissionClosedCallbacks: [],
      submissionPromise: null,
      submissionSuccessCallbacks: []
    })
    submissionPromise!.then(
      () => submissionSuccessCallbacks.forEach(callback => callback()),
      () => submissionClosedCallbacks.forEach(callback => callback())
    )
  }

  onConfirmationDrawerCloseRequest = () => {
    if (this.getOpenSubmission()) {
      this.closeWhileOpen()
      this.props.onCloseTransactionDialog?.()
      return
    }
    if (!this.state.submissionPromise || this.state.submissionStatus !== "pending") {
      // Prevent manually closing the submission progress if tx submission is pending
      this.clearSubmissionPromise()
    }
    if (this.props.onCloseTransactionDialog) {
      this.props.onCloseTransactionDialog()
    }
    this.triggerSubmissionClosedCallbacks()
  }

  clearSubmissionPromise = () => {
    this.setState({
      confirmationDialogOpen: false,
      submissionPromise: null
    })
  }

  setSubmissionPromise = (submissionPromise: Promise<any>) => {
    this.setState({ submissionPromise, submissionStatus: "pending" })

    // Not after closeWhileOpen()
    const isCurrent = () => this.state.submissionPromise === submissionPromise

    submissionPromise.then(
      () => {
        if (!isCurrent()) return
        this.setState({ submissionStatus: "fulfilled" })
        this.triggerSubmissionSuccessCallbacks()
        // Auto-close tx confirmation dialog shortly after submission successfully done
        this.submissionTimeouts.push(setTimeout(() => isCurrent() && this.clearSubmissionPromise(), 1000))
      },
      () => isCurrent() && this.setState({ submissionStatus: "rejected" })
    )
  }

  submitTransaction = async (transaction: Transaction, formValues: ReviewFormValues) => {
    const unsignedTx = transaction
    let signedTx: Transaction

    try {
      signedTx =
        formValues.signedTransaction || (await signTransaction(transaction, this.props.account, formValues.password))
      this.setState({ passwordError: null, signedTransaction: signedTx, unsignedTransaction: unsignedTx })
      return this.submitSignedTransaction(signedTx, unsignedTx)
    } catch (error) {
      if (isWrongPasswordError(error) && error instanceof Error) {
        this.setState({ passwordError: error })
        return
      } else {
        throw error
      }
    }
  }

  submitSignedTransaction = async (signedTx: Transaction, unsignedTx: Transaction) => {
    const {
      account,
      completionCallbackDelay = 1000,
      onSubmissionCompleted = () => undefined,
      onSubmissionFailure
    } = this.props
    try {
      const thirdPartySecurityService = await isThirdPartyProtected(account.testnet, account.accountID)
      if (thirdPartySecurityService) {
        await this.submitTransactionToThirdPartyService(signedTx, thirdPartySecurityService)
      } else if (
        this.state.signatureRequest &&
        (this.state.signatureRequest.status === "ready" || this.state.signatureRequest.status === "failed") &&
        !this.state.signatureRequest.external // do not submit SEP-07 signed txs via backend
      ) {
        await this.submitMultisigTransactionToStellarNetwork(this.state.signatureRequest)
      } else if (
        // handle edge case where a signature request was created from a source account
        // with master weight set to 0 --> request should be submitted to multisig service
        // although it does not require remote signatures
        this.state.signatureRequest?.status === "pending" ||
        (await requiresRemoteSignatures(account.testnet, signedTx, account.publicKey))
      ) {
        await this.submitTransactionToMultisigService(signedTx, unsignedTx)
      } else if (!this.state.signatureRequest || !this.state.signatureRequest.external) {
        await this.submitTransactionToHorizon(signedTx)
      } else {
        // skip submission for SEP-07 links with callback
        setTimeout(() => {
          this.clearSubmissionPromise()
        }, 1000)
      }

      setTimeout(() => {
        // Forms navigate in this callback, which the user would not expect minutes after leaving them
        if (this.isUnmounted) return
        this.setState(state => (state.signedTransaction === signedTx ? { signedTransaction: null } : null))
        onSubmissionCompleted(signedTx)
      }, completionCallbackDelay)
    } catch (error) {
      if (!this.state.submissionPromise && this.state.confirmationDialogOpen) {
        // Failed before anything was sent
        this.setSubmissionPromise(Promise.reject(error))
      }
      if (onSubmissionFailure && error instanceof Error) {
        onSubmissionFailure(error, signedTx)
      }
    }
  }

  submitMultisigTransactionToStellarNetwork = async (signatureRequest: MultisigTransactionResponse) => {
    const { netWorker } = await workers
    const promise = netWorker.submitMultisigTransactionToStellarNetwork(signatureRequest).then(response => {
      if (response.status !== 200) {
        throw explainSubmissionErrorResponse(response, this.props.t)
      }
      return response
    })

    this.setSubmissionPromise(promise)
    this.setState({ submissionType: SubmissionType.default })

    return promise
  }

  submitTransactionToHorizon = async (signedTransaction: Transaction) => {
    const { account, pendingSubmissions, t } = this.props

    const send = async () => {
      const { outcome, wasChecked } = await pendingSubmissions.submit(account, signedTransaction)

      if (this.state.submissionPromise === promise && !this.isUnmounted && !this.props.forceClose) {
        // The dialog shows the outcome. Otherwise the account does
        pendingSubmissions.dismiss(signedTransaction.hash().toString("hex"))
      }
      if (outcome.type !== "succeeded") {
        // Sending it again makes no sense once it was in a ledger or cannot be applied anymore
        throw Object.assign(explainOutcome(outcome, t), { isFinal: wasChecked })
      }
    }
    const promise = send()

    this.setSubmissionPromise(promise)
    this.setState({ submissionType: SubmissionType.default })

    return promise
  }

  submitTransactionToMultisigService = async (signedTransaction: Transaction, unsignedTransaction: Transaction) => {
    const { netWorker } = await workers

    // The service collects all signatures itself and rejects transactions that already have some
    if (!this.state.signatureRequest && signedTransaction.signatures.length !== 1) {
      throw CustomError("PresignedTransactionError", "The transaction has signatures, but not all it needs.")
    }

    try {
      let promise: ReturnType<typeof netWorker.submitSignature>

      if (this.state.signatureRequest) {
        promise = netWorker.submitSignature(this.state.signatureRequest, signedTransaction.toEnvelope().toXDR("base64"))
      } else {
        const multiSignatureServiceURL = await resolveMultiSignatureCoordinator(
          this.props.settings.multiSignatureCoordinator
        )

        const signatureXDR = signedTransaction.signatures[0].signature().toString("base64")
        promise = netWorker.shareTransaction(
          multiSignatureServiceURL,
          this.props.account.publicKey,
          this.props.account.testnet,
          unsignedTransaction.toEnvelope().toXDR("base64"),
          signatureXDR
        )
      }

      this.setSubmissionPromise(promise)
      this.setState({ submissionType: SubmissionType.multisig })

      const result = await promise

      if (result.submittedToStellarNetwork) {
        this.setState({ submissionType: SubmissionType.default })
      }

      return result
    } catch (error) {
      // re-throw refined error
      throw explainSubmissionErrorResponse(error as TxSubmissionResponse | undefined, this.props.t)
    }
  }

  submitTransactionToThirdPartyService = async (signedTransaction: Transaction, service: ThirdPartySecurityService) => {
    try {
      const promise = submitTransactionToThirdPartyService(signedTransaction, service, this.props.account.testnet)

      this.setSubmissionPromise(promise)
      this.setState({ submissionType: SubmissionType.thirdParty })
      return await promise
    } catch (error) {
      throw explainSubmissionErrorResponse(error as TxSubmissionResponse | undefined, this.props.t)
    }
  }

  retrySubmission = async () => {
    if (this.state.signedTransaction && this.state.unsignedTransaction) {
      return this.submitSignedTransaction(this.state.signedTransaction, this.state.unsignedTransaction)
    }
  }

  render() {
    const {
      confirmationDialogOpen,
      openSubmissionDialog,
      passwordError,
      signatureRequest,
      submissionPromise,
      unsignedTransaction: transaction,
      paymentSummary,
      paymentSummaryIsEstimated
    } = this.state

    const content = this.props.children({
      sendTransaction: this.setTransaction
    })

    return (
      <>
        {content}
        <TransactionReviewDialog
          open={confirmationDialogOpen && !this.props.forceClose}
          account={this.props.account}
          disabled={
            !transaction ||
            (hasSigned(transaction, this.props.account.publicKey, signatureRequest) &&
              signatureRequest?.status !== "ready" &&
              signatureRequest?.status !== "failed")
          }
          passwordError={passwordError ? new Error(getErrorTranslation(passwordError, this.props.t)) : undefined}
          showHash={false}
          showSource={transaction ? this.props.account.publicKey !== transaction.source : undefined}
          showSubmissionProgress={Boolean(submissionPromise)}
          signatureRequest={signatureRequest || undefined}
          transaction={transaction}
          paymentSummary={paymentSummary}
          paymentSummaryIsEstimated={paymentSummaryIsEstimated}
          onClose={this.onConfirmationDrawerCloseRequest}
          onSubmitTransaction={this.submitTransaction}
          submissionProgress={
            <ConditionalSubmissionProgress
              checking={Boolean(this.getOpenSubmission()?.isChecking)}
              onClose={this.onConfirmationDrawerCloseRequest}
              onRetry={this.retrySubmission}
              promise={submissionPromise}
              type={this.state.submissionType}
            />
          }
        />
        <ConfirmDialog
          cancelButton={<CloseButton onClick={openSubmissionDialog?.onClose} />}
          confirmButton={
            openSubmissionDialog?.onContinue ? (
              <ActionButton onClick={openSubmissionDialog.onContinue} type="primary">
                {this.props.t("generic.submission-policy.continue")}
              </ActionButton>
            ) : null
          }
          onClose={() => openSubmissionDialog?.onClose()}
          open={Boolean(openSubmissionDialog)}
          title={this.props.t("generic.submission-policy.title")}
        >
          {this.props.t(`generic.submission-policy.${openSubmissionDialog?.onContinue ? "warn" : "block"}`)}
        </ConfirmDialog>
      </>
    )
  }
}

function ConnectedTransactionSender(props: Omit<Props, "pendingSubmissions" | "settings" | "t">) {
  const pendingSubmissions = React.useContext(PendingSubmissionsContext)
  const settings = React.useContext(SettingsContext)
  return (
    <Translation>
      {t => <TransactionSender {...props} pendingSubmissions={pendingSubmissions} settings={settings} t={t} />}
    </Translation>
  )
}

export default React.memo(ConnectedTransactionSender)
