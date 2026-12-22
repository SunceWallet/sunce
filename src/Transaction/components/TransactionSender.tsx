import { TFunction } from "i18next"
import React from "react"
import { Translation } from "react-i18next"
import { Networks, Horizon, Transaction } from "@stellar/stellar-sdk"
import Zoom from "@material-ui/core/Zoom"
import { Account } from "~App/contexts/accounts"
import { SettingsContext, SettingsContextType } from "~App/contexts/settings"
import { useHorizon } from "~Generic/hooks/stellar"
import { useIsMobile } from "~Generic/hooks/userinterface"
import { isWrongPasswordError, getErrorTranslation } from "~Generic/lib/errors"
import { explainSubmissionErrorResponse, TxSubmissionResponse } from "~Generic/lib/horizonErrors"
import { resolveMultiSignatureCoordinator } from "~Generic/lib/multisig-discovery"
import { MultisigTransactionResponse } from "~Generic/lib/multisig-service"
import { reviewWebAuth } from "~Generic/lib/stellar-web-auth"
import { trackError } from "~App/contexts/notifications"
import { hasSigned, requiresRemoteSignatures, signTransaction } from "~Generic/lib/transaction"
import {
  isThirdPartyProtected,
  submitTransactionToThirdPartyService,
  ThirdPartySecurityService
} from "~Generic/lib/third-party-security"
import { workers } from "~Workers/worker-controller"
import TransactionReviewDialog from "~TransactionReview/components/TransactionReviewDialog"
import SubmissionProgress, { SubmissionType } from "./SubmissionProgress"
import { PaymentSummary } from "~Generic/lib/paymentSummary"

type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>

// Had issues with react-storybook vs electron build
type Timer = any

function ConditionalSubmissionProgress(props: {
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
  horizon: Horizon.Server
  sendTransaction: SendTransaction
}

interface Props {
  account: Account
  completionCallbackDelay?: number
  forceClose?: boolean
  horizon: Horizon.Server
  settings: SettingsContextType
  t: TFunction
  children: (props: RenderFunctionProps) => React.ReactNode
  onCloseTransactionDialog?: () => void
  onSubmissionCompleted?: (transaction: Transaction) => void
  onSubmissionFailure?: (error: Error, transaction: Transaction) => void
}

interface State {
  confirmationDialogOpen: boolean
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

  componentWillUnmount() {
    for (const timeout of this.submissionTimeouts) {
      clearTimeout(timeout)
    }
  }

  setTransaction = (
    transaction: Transaction,
    signatureRequest: MultisigTransactionResponse | null = null,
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

  onConfirmationDrawerCloseRequest = () => {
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

    submissionPromise.then(() => {
      this.setState({ submissionStatus: "fulfilled" })
      this.triggerSubmissionSuccessCallbacks()
      // Auto-close tx confirmation dialog shortly after submission successfully done
      this.submissionTimeouts.push(
        setTimeout(() => {
          this.setState({ confirmationDialogOpen: false })
        }, 1200)
      )
    })
    submissionPromise.catch(() => {
      this.setState({ submissionStatus: "rejected" })
    })
  }

  checkWebAuth = (transaction: Transaction) => {
    const review = reviewWebAuth(this.state.signatureRequest, transaction, this.props.account)
    if (review.allowed) return review

    this.clearSubmissionPromise()
    trackError(new Error(this.props.t("transaction-request.transaction.error.web-auth")))
    return null
  }

  submitTransaction = async (transaction: Transaction, formValues: { password: string | null }) => {
    if (!this.checkWebAuth(transaction)) return
    const unsignedTx = transaction
    let signedTx: Transaction

    try {
      signedTx = await signTransaction(transaction, this.props.account, formValues.password)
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
      horizon,
      onSubmissionCompleted = () => undefined,
      onSubmissionFailure
    } = this.props
    try {
      const review = this.checkWebAuth(signedTx)
      if (!review) return
      const callbackWebAuth = review.webAuth
      const thirdPartySecurityService = callbackWebAuth ? undefined : await isThirdPartyProtected(horizon, account.accountID)
      if (callbackWebAuth) {
        await this.submitTransactionToMultisigService(signedTx, unsignedTx, callbackWebAuth.callback)
      } else if (thirdPartySecurityService) {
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
        (await requiresRemoteSignatures(horizon, signedTx, account.publicKey))
      ) {
        await this.submitTransactionToMultisigService(signedTx, unsignedTx)
      } else if (!this.state.signatureRequest || !this.state.signatureRequest.external) {
        // skip submission for SEP-07 links with callback
        await this.submitTransactionToHorizon(signedTx)
      }
      setTimeout(() => {
        this.clearSubmissionPromise()
      }, 1000)

      setTimeout(() => {
        this.setState({ signedTransaction: null })
        onSubmissionCompleted(signedTx)
      }, completionCallbackDelay)
    } catch (error) {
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
    const { netWorker } = await workers

    const network = this.props.account.testnet ? Networks.TESTNET : Networks.PUBLIC
    const txEnvelopeXdr = signedTransaction
      .toEnvelope()
      .toXDR()
      .toString("base64")

    const promise = netWorker
      .submitTransaction(String(this.props.horizon.serverURL), txEnvelopeXdr, network)
      .then(response => {
        if (response.status !== 200) {
          throw explainSubmissionErrorResponse(response, this.props.t)
        }
        return response
      })

    this.setSubmissionPromise(promise)
    this.setState({ submissionType: SubmissionType.default })

    return promise
  }

  submitTransactionToMultisigService = async (
    signedTransaction: Transaction,
    unsignedTransaction: Transaction,
    webAuthCallback?: string
  ) => {
    const request = this.state.signatureRequest
    const { netWorker } = await workers

    try {
      let promise: ReturnType<typeof netWorker.submitSignature>

      if (request) {
        promise = netWorker.submitSignature(request, signedTransaction.toEnvelope().toXDR("base64"), webAuthCallback)
      } else {
        const multiSignatureServiceURL = await resolveMultiSignatureCoordinator(
          this.props.settings.multiSignatureCoordinator
        )

        if (signedTransaction.signatures.length !== 1) {
          throw Error(
            `Internal error: Expected exactly one signature on new multi-sig transaction. Got ${signedTransaction.signatures.length}.`
          )
        }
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
      passwordError,
      signatureRequest,
      submissionPromise,
      unsignedTransaction: transaction,
      paymentSummary,
      paymentSummaryIsEstimated
    } = this.state

    const content = this.props.children({
      horizon: this.props.horizon,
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
            !reviewWebAuth(signatureRequest, transaction, this.props.account).allowed ||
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
              onClose={this.onConfirmationDrawerCloseRequest}
              onRetry={this.retrySubmission}
              promise={submissionPromise}
              type={this.state.submissionType}
            />
          }
        />
      </>
    )
  }
}

function TransactionSenderWithHorizon(props: Omit<Props, "horizon" | "settings" | "t">) {
  const horizon = useHorizon(props.account.testnet)
  const settings = React.useContext(SettingsContext)
  return <Translation>{t => <TransactionSender {...props} horizon={horizon} settings={settings} t={t} />}</Translation>
}

export default React.memo(TransactionSenderWithHorizon)
