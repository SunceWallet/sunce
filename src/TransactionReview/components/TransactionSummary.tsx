import BigNumber from "big.js"
import React from "react"
import { useTranslation } from "react-i18next"
import { Operation, Transaction } from "@stellar/stellar-sdk"
import Divider from "@material-ui/core/Divider"
import useMediaQuery from "@material-ui/core/useMediaQuery"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { SigningKeyCacheContext } from "~App/contexts/caches"
import { useLiveAccountDataSet } from "~Generic/hooks/stellar-subscriptions"
import { AccountData } from "~Generic/lib/account"
import { MultisigTransactionResponse } from "~Generic/lib/multisig-service"
import { getAllSources } from "~Generic/lib/stellar"
import { getWebAuthServiceSource, isStellarWebAuthTransaction, ValidatedWebAuth } from "~Generic/lib/stellar-web-auth"
import { isPotentiallyDangerousTransaction } from "~Generic/lib/transaction"
import { SingleBalance } from "~Account/components/AccountBalances"
import { AccountName } from "~Generic/components/Fetchers"
import { VerticalLayout } from "~Layout/components/Box"
import { CopyableAddress } from "~Generic/components/PublicKey"
import { SummaryDetailsField, SummaryItem } from "./SummaryItem"
import OperationListItem from "./Operations"
import { Signers, TransactionMemo } from "./Transaction"
import { AccountCreationWarning, AddingSignerWarning, DangerousTransactionWarning } from "./Warnings"
import { PaymentSummary } from "~Generic/lib/paymentSummary"

function getTime(time: string | number) {
  const date = new Date(time)
  return date.toLocaleString()
}

function makeOperationSourceExplicit(
  operation: Operation,
  transaction: Transaction,
  localAccountPubKey?: string
): Operation {
  const effectiveSource = operation.source || transaction.source

  // Don't show the source if the source === the tx source === this account (this is the default case)
  return effectiveSource === transaction.source && (effectiveSource === localAccountPubKey || !localAccountPubKey)
    ? operation
    : { ...operation, source: effectiveSource }
}

const noHPaddingStyle = {
  paddingLeft: 0,
  paddingRight: 0
}

interface DefaultTransactionSummaryProps {
  account: Account | null
  accountData: AccountData
  canSubmit: boolean
  isDangerousSignatureRequest?: boolean
  fullWidth?: boolean
  showHash?: boolean
  showSigners?: boolean
  showSource?: boolean
  signatureRequest?: MultisigTransactionResponse
  submittedAt?: string
  testnet: boolean
  transaction: Transaction
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
}

function DefaultTransactionSummary(props: DefaultTransactionSummaryProps) {
  const { accounts } = React.useContext(AccountsContext)
  const { t } = useTranslation()

  const localAccountPublicKey = props.account ? props.account.publicKey : undefined

  const fee = BigNumber(props.transaction.fee).mul(props.transaction.operations.length).div(1e7)

  const isDangerousSignatureRequest = React.useMemo(() => {
    const trustedKeys = accounts.reduce<string[]>(
      (trusted, account) =>
        account.accountID !== account.publicKey
          ? [...trusted, account.accountID, account.publicKey]
          : [...trusted, account.accountID],
      []
    )
    return props.signatureRequest && isPotentiallyDangerousTransaction(props.transaction, trustedKeys)
  }, [accounts, props.signatureRequest, props.transaction])

  const isAccountCreation = props.transaction.operations.some((op) => op.type === "createAccount")
  const isAddingSigner = props.transaction.operations.some(
    (op) => op.type === "setOptions" && Number(op.signer?.weight || 0) > 0
  )

  const isWideScreen = useMediaQuery("(min-width:900px)")
  const widthStyling = isWideScreen
    ? { maxWidth: props.fullWidth ? "unset" : 700, minWidth: 400 }
    : { minWidth: "66vw" }

  const transaction = props.transaction
  const transactionHash = React.useMemo(() => {
    return transaction.hash().toString("hex")
  }, [transaction])

  return (
    <VerticalLayout style={widthStyling}>
      {isDangerousSignatureRequest ? <DangerousTransactionWarning /> : null}
      {isAccountCreation && props.canSubmit ? <AccountCreationWarning /> : null}
      {isAddingSigner && props.canSubmit ? <AddingSignerWarning /> : null}
      {props.transaction.operations.map((operation, index) => (
        <OperationListItem
          key={index}
          accountData={props.accountData}
          paymentSummary={props.paymentSummary}
          paymentSummaryIsEstimated={props.paymentSummaryIsEstimated}
          operation={
            props.showSource
              ? makeOperationSourceExplicit(operation, props.transaction, localAccountPublicKey)
              : operation
          }
          style={noHPaddingStyle}
          testnet={props.testnet}
          transaction={props.transaction}
        />
      ))}
      <Divider style={{ marginTop: 11, marginBottom: 11 }} />
      <TransactionMemo memo={props.transaction.memo} style={noHPaddingStyle} />
      {props.showSigners ? (
        <Signers
          accounts={accounts}
          accountData={props.accountData}
          signatureRequest={props.signatureRequest}
          style={noHPaddingStyle}
          transaction={props.transaction}
        />
      ) : null}
      <VerticalLayout grow>
        {props.showSource ? (
          <SummaryItem>
            <SummaryDetailsField
              fullWidth
              label={t("account.transaction-review.summary.item.account.label")}
              value={
                <CopyableAddress address={props.transaction.source} testnet={props.testnet} variant="short" />
              }
            />
          </SummaryItem>
        ) : null}
        {props.showHash ? (
          <SummaryItem>
            <SummaryDetailsField
              fullWidth
              label={t("account.transaction-review.summary.item.tx-hash.label")}
              value={<CopyableAddress address={transactionHash} testnet={props.testnet} variant="shorter" />}
            />
          </SummaryItem>
        ) : null}
        <SummaryItem>
          <SummaryDetailsField
            label={t("account.transaction-review.summary.item.max-fee.label")}
            value={<SingleBalance assetCode="XLM" balance={fee.toString()} inline />}
          />
          {props.submittedAt ? (
            <SummaryDetailsField
              fullWidth
              label={t("account.transaction-review.summary.item.submission.label")}
              value={getTime(props.submittedAt)}
            />
          ) : null}
        </SummaryItem>
      </VerticalLayout>
    </VerticalLayout>
  )
}

interface WebAuthTransactionSummaryProps {
  webAuth?: ValidatedWebAuth
  testnet: boolean
  transaction: Transaction
}

function WebAuthTransactionSummary(props: WebAuthTransactionSummaryProps) {
  const signingKeyCache = React.useContext(SigningKeyCacheContext).cache
  const { t } = useTranslation()
  const { timeBounds } = props.transaction

  const serviceSource = getWebAuthServiceSource(props.transaction) || props.transaction.source
  const domain = props.webAuth?.domain || signingKeyCache.get(serviceSource)
  const manageDataOperation = props.transaction.operations.find((op) => op.type === "manageData")
  const maxTime = timeBounds ? Math.round(Number.parseInt(timeBounds.maxTime, 10) * 1000) : 0

  if (!manageDataOperation) {
    throw Error(t("account.transaction-review.validation.no-manage-data-operation"))
  }

  return (
    <VerticalLayout>
      {props.webAuth?.mode === "template" && <strong>{t("transaction-request.transaction.auth-template")}</strong>}
      <SummaryItem>
        <SummaryDetailsField
          label={t("account.transaction-review.summary.item.service.label")}
          value={domain ? domain : <AccountName publicKey={serviceSource} testnet={props.testnet} />}
        />
        <SummaryDetailsField
          label={t("account.transaction-review.summary.item.authenticating-account.label")}
          value={<CopyableAddress address={manageDataOperation.source || props.transaction.source} testnet={props.testnet} variant="short" />}
        />
      </SummaryItem>
      {maxTime ? (
        <SummaryItem>
          <SummaryDetailsField
            label={t("account.transaction-review.summary.item.expiry.label")}
            value={getTime(maxTime)}
          />
        </SummaryItem>
      ) : null}
    </VerticalLayout>
  )
}

interface TransactionSummaryProps {
  account: Account | null
  canSubmit: boolean
  fullWidth?: boolean
  showHash?: boolean
  showSource?: boolean
  signatureRequest?: MultisigTransactionResponse
  submittedAt?: string
  testnet: boolean
  transaction: Transaction
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
}

function DetailedTransactionSummary(props: TransactionSummaryProps) {
  const allTxSources = getAllSources(props.transaction)
  const { accounts } = React.useContext(AccountsContext)
  const accountDataSet = useLiveAccountDataSet(allTxSources, props.testnet)
  const { t } = useTranslation()

  const accountData = accountDataSet.find(
    (someAccountData) => someAccountData.id === props.transaction.source
  )
  const showSigners = accountDataSet.some((someAccountData) => someAccountData.signers.length > 1)

  if (!accountData) {
    throw new Error(t("account.transaction-review.validation.no-account-data"))
  }

  const isDangerousSignatureRequest = React.useMemo(() => {
    const trustedKeys = accounts.reduce<string[]>(
      (trusted, account) =>
        account.accountID !== account.publicKey
          ? [...trusted, account.accountID, account.publicKey]
          : [...trusted, account.accountID],
      []
    )
    return props.signatureRequest && isPotentiallyDangerousTransaction(props.transaction, trustedKeys)
  }, [accounts, props.signatureRequest, props.transaction])

  return (
    <DefaultTransactionSummary
      {...props}
      accountData={accountData}
      isDangerousSignatureRequest={isDangerousSignatureRequest}
      showHash={props.showHash}
      showSigners={showSigners}
    />
  )
}

function TransactionSummary(props: TransactionSummaryProps) {
  return isStellarWebAuthTransaction(props.transaction) ? (
    <WebAuthTransactionSummary
      testnet={props.testnet}
      transaction={props.transaction}
      webAuth={props.signatureRequest?.webAuth}
    />
  ) : (
    <DetailedTransactionSummary {...props} />
  )
}

export default React.memo(TransactionSummary)
