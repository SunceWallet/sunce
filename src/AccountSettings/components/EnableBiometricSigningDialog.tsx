import React from "react"
import { useTranslation } from "react-i18next"
import Dialog from "@material-ui/core/Dialog"
import DialogContent from "@material-ui/core/DialogContent"
import DialogTitle from "@material-ui/core/DialogTitle"
import Typography from "@material-ui/core/Typography"
import FingerprintIcon from "@material-ui/icons/Fingerprint"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { CompactDialogTransition } from "~App/theme"
import { ActionButton, DialogActionsBox } from "~Generic/components/DialogActions"
import PasswordField from "~Generic/components/PasswordField"
import { isBiometricCanceledError, isWrongPasswordError, renderFormFieldError } from "~Generic/lib/errors"

const platformKey = import.meta.env.VITE_PLATFORM === "ios" ? "ios" : "default"

interface FormProps {
  account: Account
  loading: boolean
  onClose: () => void
  setLoading: (loading: boolean) => void
}

function EnableBiometricSigningForm(props: FormProps) {
  const { account, loading, onClose, setLoading } = props
  const { enableBiometricSigning } = React.useContext(AccountsContext)
  const [password, setPassword] = React.useState("")
  const [passwordError, setPasswordError] = React.useState<Error>()
  const [failed, setFailed] = React.useState(false)
  const { t } = useTranslation()

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (loading) return

    setFailed(false)
    setPasswordError(undefined)
    if (!password) {
      setPasswordError(new Error(t("account-settings.set-password.validation.previous-password-missing")))
      return
    }

    setLoading(true)
    try {
      await enableBiometricSigning(account, password)
      onClose()
    } catch (error) {
      if (isWrongPasswordError(error)) {
        setPasswordError(error)
      } else if (!isBiometricCanceledError(error)) {
        setFailed(true)
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <form noValidate onSubmit={submit}>
      <DialogContent>
        <Typography variant="body2">{t(`account-settings.biometric-signing.info.${platformKey}`)}</Typography>
        <PasswordField
          autoFocus={import.meta.env.VITE_PLATFORM !== "ios"}
          error={Boolean(passwordError)}
          fullWidth
          label={
            passwordError
              ? renderFormFieldError(passwordError, t)
              : t("account-settings.set-password.textfield.prev-password.label")
          }
          margin="normal"
          onChange={event => setPassword(event.target.value)}
          value={password}
        />
        {failed ? (
          <Typography color="error" role="alert" variant="body2">
            {t(`account-settings.biometric-signing.failed.${platformKey}`)}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActionsBox desktopStyle={{ margin: "8px 24px 16px" }} preventMobileActionsBox smallDialog>
        <ActionButton disabled={loading} onClick={onClose}>
          {t("account-settings.biometric-signing.action.cancel")}
        </ActionButton>
        <ActionButton icon={<FingerprintIcon />} loading={loading} type="submit">
          {t("account-settings.biometric-signing.action.turn-on")}
        </ActionButton>
      </DialogActionsBox>
    </form>
  )
}

interface Props {
  account: Account
  onClose: () => void
  open: boolean
}

function EnableBiometricSigningDialog(props: Props) {
  const [loading, setLoading] = React.useState(false)
  const { t } = useTranslation()

  return (
    <Dialog
      onClose={loading ? undefined : props.onClose}
      open={props.open}
      TransitionComponent={CompactDialogTransition}
    >
      <DialogTitle>{t(`account-settings.settings.biometric-signing.text.primary.${platformKey}`)}</DialogTitle>
      <EnableBiometricSigningForm
        account={props.account}
        loading={loading}
        onClose={props.onClose}
        setLoading={setLoading}
      />
    </Dialog>
  )
}

export default React.memo(EnableBiometricSigningDialog)
