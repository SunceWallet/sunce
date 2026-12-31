import React from "react"
import { useTranslation } from "react-i18next"
import ListItemText from "@material-ui/core/ListItemText"
import Switch from "@material-ui/core/Switch"
import FingerprintIcon from "@material-ui/icons/Fingerprint"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { trackError } from "~App/contexts/notifications"
import { isBiometricAuthAvailable } from "~Platform/bio-auth"
import AccountSettingsItem from "./AccountSettingsItem"
import EnableBiometricSigningDialog from "./EnableBiometricSigningDialog"

const platformKey = import.meta.env.VITE_PLATFORM === "ios" ? "ios" : "default"

interface Props {
  account: Account
  listItemTextStyle?: React.CSSProperties
}

function BiometricSigningItem(props: Props) {
  const { disableBiometricSigning } = React.useContext(AccountsContext)
  const [availability, setAvailability] = React.useState<BiometricAvailability>({ available: false, enrolled: false })
  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [turningOff, setTurningOff] = React.useState(false)
  const { t } = useTranslation()

  const isOn = Boolean(props.account.biometricSigning)
  const closeDialog = React.useCallback(() => setDialogOpen(false), [])

  React.useEffect(() => {
    isBiometricAuthAvailable()
      .then(setAvailability)
      .catch(trackError)
  }, [])

  const toggle = () => {
    if (isOn) {
      setTurningOff(true)
      disableBiometricSigning(props.account)
        .catch(trackError)
        .then(() => setTurningOff(false))
    } else {
      setDialogOpen(true)
    }
  }

  // It can always be turned off, whatever the phone supports now
  if (!availability.available && !isOn) {
    return null
  }
  const disabled = turningOff || (!availability.enrolled && !isOn)

  return (
    <>
      <AccountSettingsItem
        disabled={disabled}
        icon={<FingerprintIcon style={{ fontSize: "100%" }} />}
        onClick={disabled ? undefined : toggle}
      >
        <ListItemText
          primary={t(`account-settings.settings.biometric-signing.text.primary.${platformKey}`)}
          secondary={
            !availability.enrolled && !isOn
              ? t("app-settings.settings.biometric-lock.text.secondary.not-enrolled")
              : t("account-settings.settings.biometric-signing.text.secondary")
          }
          style={props.listItemTextStyle}
        />
        {/* The click on the item toggles it */}
        <Switch checked={isOn} color="primary" disabled={disabled} />
      </AccountSettingsItem>
      <EnableBiometricSigningDialog account={props.account} onClose={closeDialog} open={dialogOpen} />
    </>
  )
}

export default React.memo(BiometricSigningItem)
