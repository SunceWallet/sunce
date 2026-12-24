import React from "react"
import { useTranslation } from "react-i18next"
import { Asset, Transaction } from "@stellar/stellar-sdk"
import InputAdornment from "@material-ui/core/InputAdornment"
import useMediaQuery from "@material-ui/core/useMediaQuery"
import TextField from "@material-ui/core/TextField"
import AccountBoxIcon from "@material-ui/icons/AccountBox"
import VerifiedUserIcon from "@material-ui/icons/VerifiedUser"
import { Account } from "~App/contexts/accounts"
import { DialogsContext } from "~App/contexts/dialogs"
import { useSavedAddressesSyncOnMount } from "~App/contexts/savedAddresses"
import { AccountData } from "~Generic/lib/account"
import DialogBody from "~Layout/components/DialogBody"
import { AccountActionButton } from "~Generic/components/AccountActionButton"
import { ActionButton, DialogActionsBox } from "~Generic/components/DialogActions"
import MainTitle from "~Generic/components/MainTitle"

interface Props {
  account: Account
  accountData: AccountData
  createAddAssetTransaction: (asset: Asset, options: { limit?: string }) => any
  onClose: () => void
  sendTransaction: (createTransactionToSend: () => Promise<Transaction>) => any
  txCreationPending: boolean
}

function CustomTrustlineDialog(props: Props) {
  const [code, setCode] = React.useState("")
  const [issuerPublicKey, setIssuerPublicKey] = React.useState("")
  const [limit, setLimit] = React.useState("")
  const isWidthMax450 = useMediaQuery("(max-width:450px)")
  const { t } = useTranslation()
  const { openSavedAddresses } = React.useContext(DialogsContext)
  useSavedAddressesSyncOnMount()

  const createTransaction = () =>
    props.createAddAssetTransaction(new Asset(code, issuerPublicKey), { limit: limit || undefined })
  const addCustomAsset = () => props.sendTransaction(createTransaction)

  const handleOnSavedAddressClick = React.useCallback(
    (address: string) => {
      setIssuerPublicKey(address)
      openSavedAddresses(null)
    },
    [openSavedAddresses]
  )

  const handleSavedAddressesClick = React.useCallback(() => {
    openSavedAddresses({
      onSelect: handleOnSavedAddressClick
    })
  }, [handleOnSavedAddressClick, openSavedAddresses])

  const savedAddressesAdornment = React.useMemo(
    () => (
      <InputAdornment disableTypography position="end">
        <AccountBoxIcon onClick={handleSavedAddressesClick} style={{ cursor: "pointer" }} />
      </InputAdornment>
    ),
    [handleSavedAddressesClick]
  )

  return (
    <DialogBody
      top={<MainTitle hideBackButton onBack={props.onClose} title={t("account-settings.custom-trustline.title")} />}
    >
      <form noValidate style={{ display: "block", width: "100%" }}>
        <TextField
          label={t("account-settings.custom-trustline.textfield.code.label")}
          placeholder="EURT, USDT, BTC, ..."
          autoFocus={import.meta.env.VITE_PLATFORM !== "ios"}
          margin="dense"
          name="asset-code"
          value={code}
          onChange={event => setCode(event.target.value)}
        />
        <TextField
          fullWidth
          label={t("account-settings.custom-trustline.textfield.issuer.label")}
          placeholder={t("account-settings.custom-trustline.textfield.issuer.placeholder")}
          margin="dense"
          name="asset-issuer"
          value={issuerPublicKey}
          onChange={event => setIssuerPublicKey(event.target.value)}
          InputProps={{
            endAdornment: savedAddressesAdornment
          }}
        />
        <TextField
          inputProps={{
            pattern: "^[0-9]*(.[0-9]+)?$",
            inputMode: "decimal"
          }}
          fullWidth
          label={t("account-settings.custom-trustline.textfield.limit.label")}
          placeholder={t("account-settings.custom-trustline.textfield.limit.placeholder")}
          margin="dense"
          name="trust-limit"
          value={limit}
          type="number"
          onChange={event => setLimit(event.target.value)}
        />
        {/* Not in the DialogBody's `actions` prop as it's not a fullscreen dialog */}
        <DialogActionsBox preventMobileActionsBox>
          <ActionButton onClick={props.onClose}>{t("account-settings.custom-trustline.action.cancel")}</ActionButton>
          <AccountActionButton
            account={props.account}
            icon={<VerifiedUserIcon />}
            loading={props.txCreationPending}
            onClick={addCustomAsset}
            type="primary"
          >
            {isWidthMax450
              ? t("account-settings.custom-trustline.action.trust.short")
              : t("account-settings.custom-trustline.action.trust.long")}
          </AccountActionButton>
        </DialogActionsBox>
      </form>
    </DialogBody>
  )
}

export default React.memo(CustomTrustlineDialog)
