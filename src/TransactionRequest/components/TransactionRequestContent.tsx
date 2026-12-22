import Box from "@material-ui/core/Box"
import makeStyles from "@material-ui/core/styles/makeStyles"
import Typography from "@material-ui/core/Typography"
import CloseIcon from "@material-ui/icons/Close"
import SendIcon from "@material-ui/icons/Send"
import { TransactionStellarUri } from "@suncewallet/stellar-uri"
import BigNumber from "big.js"
import React from "react"
import { useTranslation } from "react-i18next"
import { Horizon } from "@stellar/stellar-sdk"
import AccountSelectionList from "~Account/components/AccountSelectionList"
import { Account } from "~App/contexts/accounts"
import { trackError } from "~App/contexts/notifications"
import { ActionButton, DialogActionsBox } from "~Generic/components/DialogActions"
import Portal from "~Generic/components/Portal"
import { getBaseAccountId } from "~Generic/lib/transaction"
import { getTransactionReplacements, prepareTransactionRequest, prepareWebAuthRequest } from "../lib/replacements"
import { bindWebAuth, isWebAuthCandidate } from "~Generic/lib/stellar-web-auth"
import { workers } from "~Workers/worker-controller"
import { RefStateObject } from "~Generic/hooks/userinterface"
import { useTransactionTitle } from "~TransactionReview/components/TransactionReviewDialog"
import TransactionSummary from "~TransactionReview/components/TransactionSummary"
import { SendTransaction } from "../../Transaction/components/TransactionSender"
import { MultisigTransactionStatus } from "~Generic/lib/multisig-service"

const useStyles = makeStyles(() => ({
  root: {
    display: "flex",
    flexDirection: "column",
    padding: "12px 0 0"
  },
  uriContainer: {
    paddingTop: 32,
    paddingBottom: 32
  }
}))

interface TransactionRequestContentProps {
  verifiedSigningKey?: string
  accounts: Account[]
  actionsRef: RefStateObject
  horizon: Horizon.Server
  onClose: () => void
  onAccountChange: (account: Account) => void
  selectedAccount: Account | null
  sendTransaction: SendTransaction
  txStellarUri: TransactionStellarUri
}

function TransactionRequestContent(props: TransactionRequestContentProps) {
  const { onAccountChange, onClose, sendTransaction } = props
  const { msg, pubkey, isTestNetwork: testnet } = props.txStellarUri
  const transaction = React.useMemo(() => props.txStellarUri.getTransaction(), [props.txStellarUri])
  const replacements = React.useMemo(() => {
    try {
      return getTransactionReplacements(props.txStellarUri, transaction)
    } catch {
      return null
    }
  }, [props.txStellarUri, transaction])
  const [replacementError, setReplacementError] = React.useState(false)
  const [authError, setAuthError] = React.useState(false)
  const isAuth = isWebAuthCandidate(transaction)
  const active = React.useRef(false)
  React.useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const [txCreationPending, setTxCreationPending] = React.useState(false)

  const classes = useStyles()
  const { t } = useTranslation()
  const getTitle = useTransactionTitle()

  const selectableAccounts = React.useMemo(() => {
    if (pubkey) {
      // pubkey parameter specifies public key of the account that should sign
      const requiredAccount = props.accounts.find(acc => acc.publicKey === pubkey)
      return requiredAccount ? [requiredAccount] : []
    } else {
      return props.accounts
    }
  }, [props.accounts, pubkey])

  const selectedAccount = props.selectedAccount
  const canSelect = selectableAccounts.some(account => account.publicKey === selectedAccount?.publicKey)

  const getNewSeqNumber = React.useCallback(
    async (account: string) => {
      const fetchedSeqNum = await props.horizon.loadAccount(getBaseAccountId(account)).then(acc => acc.sequence)
      const newSeqNum = BigNumber(fetchedSeqNum)
        .add(1)
        .toString()
      return newSeqNum
    },
    [props.horizon]
  )

  const onSelect = React.useCallback(async () => {
    if (!replacements || !selectedAccount || !canSelect || txCreationPending) return

    try {
      setReplacementError(false)
      setAuthError(false)
      setTxCreationPending(true)
      const auth = isAuth
        ? await prepareWebAuthRequest(
            props.txStellarUri,
            props.verifiedSigningKey,
            selectedAccount,
            async domain => (await workers).netWorker.fetchStellarToml(domain, { timeout: 10000 })
          )
        : null
      if (isAuth && !auth) {
        setAuthError(true)
        return
      }
      const newTx = auth
        ? auth.transaction
        : await prepareTransactionRequest(transaction, replacements, selectedAccount.publicKey, getNewSeqNumber)
      if (!active.current) return
      if (!newTx) {
        setReplacementError(true)
        return
      }

      // if the link has callback, create a signatureRequest so that it goes via multisig flow
      // multisig flow skips submission to the network now and that's what we want for SEP07 links with callbacks
      if (props.txStellarUri.callback) {
        const signatureRequest = {
          created_at: Date.now().toString(),
          cursor: "",
          hash: transaction.toXDR(),
          req: props.txStellarUri.toString(),
          status: MultisigTransactionStatus.pending,
          signed_by: [],
          signers: [],
          updated_at: Date.now().toString(),
          external: true
        }

        if (auth) bindWebAuth(signatureRequest, auth.webAuth)
        sendTransaction(newTx, signatureRequest)
      } else {
        sendTransaction(newTx)
      }
    } catch (error) {
      trackError(error)
    } finally {
      setTxCreationPending(false)
    }
  }, [
    getNewSeqNumber,
    isAuth,
    props.verifiedSigningKey,
    props.txStellarUri,
    selectedAccount,
    replacements,
    canSelect,
    sendTransaction,
    transaction,
    txCreationPending
  ])

  const dialogActions = React.useMemo(
    () => (
      <DialogActionsBox desktopStyle={{ marginTop: 64 }}>
        <ActionButton icon={<CloseIcon style={{ fontSize: 16 }} />} onClick={onClose}>
          {t("transaction-request.transaction.action.dismiss")}
        </ActionButton>
        <ActionButton
          icon={<SendIcon style={{ fontSize: 16 }} />}
          disabled={!replacements || !canSelect}
          loading={txCreationPending}
          onClick={onSelect}
          type="primary"
        >
          {t("transaction-request.transaction.action.select")}
        </ActionButton>
      </DialogActionsBox>
    ),
    [onSelect, onClose, canSelect, replacements, t, txCreationPending]
  )

  return (
    <Box>
      {msg && (
        <Typography>
          <b>{t("transaction-request.transaction.uri-content.message")}:</b> {msg}
        </Typography>
      )}
      {authError && <Typography color="error">{t("transaction-request.transaction.error.web-auth")}</Typography>}
      {!replacements || replacementError ? (
        <Typography color="error">
          {t(
            replacements
              ? "transaction-request.transaction.error.signed-replacement"
              : "transaction-request.transaction.error.unsupported-replacement"
          )}
        </Typography>
      ) : null}
      {replacements && (
        <>
          <Box className={classes.uriContainer}>
            <Typography variant="h6">
              {isAuth ? t("transaction-request.transaction.auth-request") : getTitle(transaction)}
            </Typography>
            {!isAuth && (
              <TransactionSummary
                account={null}
                fullWidth
                showSource={!replacements.replaceTransactionSource}
                canSubmit={false}
                transaction={transaction}
                testnet={testnet}
              />
            )}
          </Box>
          {selectableAccounts.length > 0 ? (
            <>
              <Typography variant="h6">
                {t(
                  replacements.sourceTargets.length > 1
                    ? "transaction-request.transaction.account-selector.multiple-sources"
                    : replacements.sourceTargets.length
                      ? "transaction-request.transaction.account-selector.source-account"
                      : "transaction-request.transaction.account-selector.signing-account"
                )}
              </Typography>
              {replacements.hints.map(hint => (
                <Typography key={hint} variant="body1">
                  <b>{t("transaction-request.transaction.hint")}:</b> {hint}
                </Typography>
              ))}
              <AccountSelectionList
                accounts={selectableAccounts}
                disabled={txCreationPending}
                selectedAccount={props.selectedAccount || undefined}
                onChange={onAccountChange}
                testnet={testnet}
              />
            </>
          ) : (
            <Typography align="center" color="error" variant="h6" style={{ paddingTop: 16 }}>
              {pubkey
                ? t("transaction-request.transaction.error.signer-not-imported", { signer: pubkey })
                : t("transaction-request.transaction.error.no-eligible-accounts")}
            </Typography>
          )}
        </>
      )}
      <Portal target={props.actionsRef.element}>{dialogActions}</Portal>
    </Box>
  )
}

export default TransactionRequestContent
