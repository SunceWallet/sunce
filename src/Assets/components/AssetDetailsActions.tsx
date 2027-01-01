import React from "react"
import { useTranslation } from "react-i18next"
import { Asset, Operation, Transaction } from "@stellar/stellar-sdk"
import Dialog from "@material-ui/core/Dialog"
import ClearIcon from "@material-ui/icons/Clear"
import SwapHorizIcon from "@material-ui/icons/SwapHoriz"
import SendIcon from "@material-ui/icons/Send"
import { Account } from "~App/contexts/accounts"
import { AppModeContext } from "~App/contexts/appMode"
import { trackError } from "~App/contexts/notifications"
import * as routes from "~App/routes"
import { CompactDialogTransition } from "~App/theme"
import { useLiveAccountData } from "~Generic/hooks/stellar-subscriptions"
import { useRouter } from "~Generic/hooks/userinterface"
import { createTransaction } from "~Generic/lib/transaction"
import { findMatchingBalanceLine, stringifyAsset } from "~Generic/lib/stellar"
import { AccountActionButton } from "~Generic/components/AccountActionButton"
import { DialogActionsBox } from "~Generic/components/DialogActions"
import TransactionSender, { SendTransaction } from "~Transaction/components/TransactionSender"
import RemoveTrustlineDialog from "./RemoveTrustline"

const dialogActionsBoxStyle: React.CSSProperties = {
  marginTop: 8
}

interface Props {
  account: Account
  asset: Asset
  sendTransaction: SendTransaction
}

function AssetDetailsActions(props: Props) {
  const { account, asset } = props
  const [removalDialogOpen, setRemovalDialogOpen] = React.useState(false)
  const [txCreationPending, setTxCreationPending] = React.useState(false)
  const router = useRouter()
  const { t } = useTranslation()
  const { noDexMode } = React.useContext(AppModeContext)

  const accountData = useLiveAccountData(account.accountID, account.testnet)

  const balance = findMatchingBalanceLine(accountData.balances, asset)

  const createAddAssetTransaction = async (options: { limit?: string } = {}) => {
    const operations = [Operation.changeTrust({ asset, limit: options.limit })]
    return createTransaction(operations, {
      walletAccount: props.account
    })
  }

  const navigateBackDelayed = React.useCallback(() => {
    setTimeout(() => router.history.push(routes.account(props.account.id)), 1300)
  }, [props.account, router.history])

  const sendTransaction = async (createTransactionToSend: () => Promise<Transaction>) => {
    try {
      setTxCreationPending(true)
      const transaction = await createTransactionToSend()
      setTxCreationPending(false)
      await props.sendTransaction(transaction)
      closeRemovalDialog()
      navigateBackDelayed()
    } catch (error) {
      setTxCreationPending(false)
      trackError(error)
    }
  }

  const addThisAsset = () => sendTransaction(() => createAddAssetTransaction())
  const closeRemovalDialog = React.useCallback(() => setRemovalDialogOpen(false), [])
  const removeThisAsset = React.useCallback(() => setRemovalDialogOpen(true), [])

  const tradeThisAsset = React.useCallback(
    () => router.history.push(routes.tradeAsset(props.account.id, undefined, stringifyAsset(asset))),
    [asset, props.account.id, router.history]
  )

  const sendThisAsset = React.useCallback(
    () => router.history.push(routes.createPayment(props.account.id, stringifyAsset(asset))),
    [asset, props.account.id, router.history]
  )

  // An account that is not funded yet has no XLM, which cannot be added like other assets
  if (asset.isNative() && !balance) return null

  return (
    <>
      <DialogActionsBox desktopStyle={dialogActionsBoxStyle} smallDialog>
        {balance ? (
          <>
            {asset.isNative() ? null : (
              <AccountActionButton account={account} icon={<ClearIcon />} onClick={removeThisAsset} type="secondary">
                {t("account.add-asset.action.remove")}
              </AccountActionButton>
            )}
            {noDexMode ? null : (
              <AccountActionButton account={account} icon={<SwapHorizIcon />} onClick={tradeThisAsset} type="primary">
                {t("account.add-asset.action.trade")}
              </AccountActionButton>
            )}
            <AccountActionButton account={account} icon={<SendIcon />} onClick={sendThisAsset} type="primary">
              {t("account.action.send")}
            </AccountActionButton>
          </>
        ) : (
          <AccountActionButton account={account} loading={txCreationPending} onClick={addThisAsset} type="primary">
            {t("account.add-asset.action.add-asset")}
          </AccountActionButton>
        )}
      </DialogActionsBox>
      <Dialog open={removalDialogOpen} onClose={closeRemovalDialog} TransitionComponent={CompactDialogTransition}>
        <RemoveTrustlineDialog
          account={props.account}
          accountData={accountData}
          asset={asset}
          onClose={closeRemovalDialog}
          onRemoved={navigateBackDelayed}
        />
      </Dialog>
    </>
  )
}

function ConnectedAssetDetailsActions(props: Omit<Props, "sendTransaction">) {
  return (
    <TransactionSender account={props.account}>
      {({ sendTransaction }) => (
        <AssetDetailsActions {...props} sendTransaction={sendTransaction} />
      )}
    </TransactionSender>
  )
}

export default React.memo(ConnectedAssetDetailsActions)
