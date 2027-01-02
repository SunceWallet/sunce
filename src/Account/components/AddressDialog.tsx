import React from "react"
import { useTranslation } from "react-i18next"
import ButtonBase from "@material-ui/core/ButtonBase"
import IconButton from "@material-ui/core/IconButton"
import Menu from "@material-ui/core/Menu"
import Typography from "@material-ui/core/Typography"
import EditIcon from "@material-ui/icons/Edit"
import FileCopyIcon from "@material-ui/icons/FileCopyOutlined"
import MoreVertIcon from "@material-ui/icons/MoreVert"
import OpenInNewIcon from "@material-ui/icons/OpenInNew"
import PersonAddIcon from "@material-ui/icons/PersonAdd"
import SendIcon from "@material-ui/icons/Send"
import VisibilityIcon from "@material-ui/icons/Visibility"
import VisibilityOffIcon from "@material-ui/icons/VisibilityOff"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { DialogsContext } from "~App/contexts/dialogs"
import { HiddenSendersContext } from "~App/contexts/hiddenSenders"
import { trackError } from "~App/contexts/notifications"
import { SavedAddressesContext } from "~App/contexts/savedAddresses"
import * as routes from "~App/routes"
import { AccountActionButton } from "~Generic/components/AccountActionButton"
import ContextMenu from "~Generic/components/ContextMenu"
import { DialogActionsBox } from "~Generic/components/DialogActions"
import InlineLoader from "~Generic/components/InlineLoader"
import MainTitle from "~Generic/components/MainTitle"
import { Address } from "~Generic/components/PublicKey"
import { useFederationLookup } from "~Generic/hooks/stellar"
import {
  useLiveAccountData,
  useLiveRecentTransactions,
  useOlderTransactions
} from "~Generic/hooks/stellar-subscriptions"
import { useClipboard, useIsMobile, useRouter } from "~Generic/hooks/userinterface"
import { useLoadingState } from "~Generic/hooks/util"
import { CustomError, getErrorTranslation } from "~Generic/lib/errors"
import { baseAccount } from "~Generic/lib/paymentSummary"
import { isStellarAddress, isValidAccountAddress } from "~Generic/lib/stellar-address"
import DialogBody from "~Layout/components/DialogBody"
import { openLink } from "~Platform/links"
import { getRowsWithAddress } from "../lib/addressPage"
import { useButtonStyles } from "./AccountActions"
import { AccountContextMenuItem } from "./AccountContextMenu"
import TransactionList from "./TransactionList"

/** Of the saved history. Most of it does not match, so small steps would only make the search slower */
const SEARCH_STEP = 200

/** The `G…` account, as the history knows no other addresses. Only an address like alice*example.org has to be looked up */
function useAccountID(address: string): { accountID?: string; error?: Error } {
  const { lookupFederationRecord } = useFederationLookup()
  const [result, setResult] = React.useState<{ accountID?: string; error?: Error }>(() =>
    isStellarAddress(address) ? {} : { accountID: baseAccount(address) }
  )

  React.useEffect(() => {
    if (!isStellarAddress(address)) return
    let isOutdated = false

    lookupFederationRecord(address)
      .then(({ account_id }) => {
        if (!isValidAccountAddress(account_id)) {
          throw CustomError("StellarAddressNotFoundError", `Stellar address not found: ${address}`, { address })
        }
        return { accountID: baseAccount(account_id) }
      })
      .catch((error) => ({ error }))
      .then((newResult) => {
        if (!isOutdated) setResult(newResult)
      })
    return () => {
      isOutdated = true
    }
  }, [address, lookupFederationRecord])

  return result
}

function AddressTransactions(props: { account: Account; accountID: string; address: string }) {
  const { account, accountID } = props
  const { t } = useTranslation()
  const { olderTransactionsAvailable, transactions } = useLiveRecentTransactions(account.accountID, account.testnet)
  const fetchPage = useOlderTransactions(account.accountID, account.testnet, SEARCH_STEP)
  const [loadingState, handleLoading] = useLoadingState()

  const matches = React.useMemo(
    () => getRowsWithAddress(account.accountID, accountID, transactions),
    [account.accountID, accountID, transactions]
  )
  const loadMore = React.useCallback(() => handleLoading(fetchPage().catch(trackError)), [fetchPage, handleLoading])

  return (
    <TransactionList
      account={account}
      address={props.address}
      allTransactions={transactions}
      background="transparent"
      loadingMoreTransactions={loadingState.type === "pending"}
      olderTransactionsAvailable={olderTransactionsAvailable}
      onFetchMoreTransactions={loadMore}
      title={t("account.address-page.title")}
      transactions={matches}
    />
  )
}

function AddressMenu(props: { account: Account; accountID?: string }) {
  const { account, accountID = "" } = props
  const { add, hiddenSenders, remove } = React.useContext(HiddenSendersContext)
  const isSmallScreen = useIsMobile()
  const { t } = useTranslation()
  const isHidden = Boolean(hiddenSenders[accountID])

  const openInStellarExpert = () =>
    openLink(`https://stellar.expert/explorer/${account.testnet ? "testnet" : "public"}/account/${accountID}`)

  return (
    <ContextMenu
      anchor={({ onOpen }) => (
        <IconButton aria-label={t("account.address-page.menu")} color="inherit" edge="end" onClick={onOpen}>
          <MoreVertIcon />
        </IconButton>
      )}
      menu={({ anchorEl, closeAndCall, onClose, open }) => (
        <Menu
          anchorEl={isSmallScreen ? document.body : anchorEl}
          disableAutoFocusItem={isSmallScreen}
          onClose={onClose}
          open={open}
        >
          <AccountContextMenuItem
            disabled={!accountID}
            icon={isHidden ? <VisibilityIcon /> : <VisibilityOffIcon />}
            label={
              isHidden ? t("account.address-page.show-sender") : t("account.transaction-review.action.hide-sender")
            }
            onClick={closeAndCall(() => (isHidden ? remove(accountID) : add(accountID)))}
          />
          <AccountContextMenuItem
            disabled={!accountID}
            icon={<OpenInNewIcon />}
            label={t("account.transaction-review.action.inspect")}
            onClick={closeAndCall(openInStellarExpert)}
          />
        </Menu>
      )}
    />
  )
}

function SendButton(props: { account: Account; onClick: () => void }) {
  const { account } = props
  const accountData = useLiveAccountData(account.accountID, account.testnet)
  const classes = useButtonStyles()
  const { t } = useTranslation()
  const isDisabled =
    accountData.balances.length === 0 || !accountData.signers.some((signer) => signer.key === account.publicKey)

  return (
    <DialogActionsBox>
      <AccountActionButton
        account={account}
        className={classes.button}
        disabled={isDisabled}
        icon={<SendIcon style={{ fontSize: "110%" }} />}
        onClick={props.onClick}
        type="primary"
      >
        {t("account.action.send")}
      </AccountActionButton>
    </DialogActionsBox>
  )
}

interface AddressDialogProps {
  account: Account
  /** As it was saved, so it can also be `M…` or alice*example.org */
  address: string
  onClose: () => void
}

/** The page of an account that is not open, see doc/transactions-with-address.md */
function AddressDialog(props: AddressDialogProps) {
  const { account, address } = props
  const { accounts } = React.useContext(AccountsContext)
  const { openSavedAddresses } = React.useContext(DialogsContext)
  const { savedAddresses } = React.useContext(SavedAddressesContext)
  const clipboard = useClipboard()
  const router = useRouter()
  const { t } = useTranslation()
  const { accountID, error } = useAccountID(address)

  const ownAccount = accounts.find((other) => other.accountID === accountID && other.testnet === account.testnet)
  const isSaved = Boolean(savedAddresses[address])
  const name = savedAddresses[address]?.label || ownAccount?.name

  const openPayment = () => router.history.push(routes.createPayment(account.id) + router.history.location.search)

  return (
    <DialogBody
      actions={<SendButton account={account} onClick={openPayment} />}
      actionsPosition="bottom"
      excessWidth={12}
      top={
        <>
          <MainTitle
            actions={
              <div style={{ display: "flex" }}>
                {ownAccount ? null : (
                  <IconButton
                    aria-label={t(isSaved ? "account.address-page.edit-contact" : "account.address-page.save-contact")}
                    color="inherit"
                    onClick={() => openSavedAddresses({ address })}
                  >
                    {isSaved ? <EditIcon /> : <PersonAddIcon />}
                  </IconButton>
                )}
                <AddressMenu account={account} accountID={accountID} />
              </div>
            }
            nowrap
            onBack={props.onClose}
            title={name || <Address address={address} showRaw testnet={account.testnet} variant="short" />}
            titleStyle={{ lineHeight: 1.5, overflow: "hidden", textOverflow: "ellipsis" }}
          />
          <ButtonBase
            onClick={() => clipboard.copyToClipboard(address)}
            style={{ fontSize: "0.9rem", padding: "4px 0", textAlign: "left" }}
          >
            <span style={{ overflowWrap: "anywhere" }}>{address}</span>
            <FileCopyIcon style={{ flexShrink: 0, fontSize: "1.2rem", marginLeft: 12 }} />
          </ButtonBase>
        </>
      }
    >
      {accountID ? (
        <AddressTransactions account={account} accountID={accountID} address={address} />
      ) : error ? (
        <Typography align="center" color="error" role="alert" style={{ padding: "32px 0" }}>
          {getErrorTranslation(error, t)}
        </Typography>
      ) : (
        <InlineLoader />
      )}
    </DialogBody>
  )
}

export default AddressDialog
