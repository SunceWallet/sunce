import BigNumber from "big.js"
import { nanoid } from "nanoid"
import React from "react"
import { useTranslation } from "react-i18next"
import { Transaction } from "@stellar/stellar-sdk"
import CheckIcon from "@material-ui/icons/Check"
import CloseIcon from "@material-ui/icons/Close"
import FingerprintIcon from "@material-ui/icons/Fingerprint"
import OpenInNewIcon from "@material-ui/icons/OpenInNew"
import VisibilityOffIcon from "@material-ui/icons/VisibilityOff"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { SettingsContext } from "~App/contexts/settings"
import { HiddenSendersContext } from "~App/contexts/hiddenSenders"
import { RefStateObject } from "~Generic/hooks/userinterface"
import { isBiometricCanceledError, isBiometricResetError, renderFormFieldError } from "~Generic/lib/errors"
import { MultisigTransactionResponse } from "~Generic/lib/multisig-service"
import { openLink } from "~Platform/links"
import { ActionButton, DialogActionsBox } from "~Generic/components/DialogActions"
import { VerticalLayout } from "~Layout/components/Box"
import Portal from "~Generic/components/Portal"
import { Box } from "~Layout/components/Box"
import DismissalConfirmationDialog from "./DismissalConfirmationDialog"
import TransactionSummary from "./TransactionSummary"
import PasswordField from "~Generic/components/PasswordField"
import Link from "@material-ui/core/Link"
import Typography from "@material-ui/core/Typography"
import makeStyles from "@material-ui/core/styles/makeStyles"
import { PaymentSummary } from "~Generic/lib/paymentSummary"

const useLinkStyles = makeStyles(() => ({
  linkBox: {
    display: "flex",
    justifyContent: "center",
    margin: "12px 0 16px",
    flexDirection: "column",
    flexWrap: "wrap",
    gap: "8px",
    alignItems: "end"
  },
  link: {
    display: "flex",
    gap: "4px",
    fontSize: "1.2rem"
  }
}))

const platformKey = import.meta.env.VITE_PLATFORM === "ios" ? "ios" : "default"

interface FormValues {
  password: string | null
}

export interface ReviewFormValues extends FormValues {
  /** Set instead of the password if the user signed with biometrics */
  signedTransaction?: Transaction
}

type FormErrors = { [formField in keyof FormValues]: Error | null }

interface Props {
  account: Account
  actionsRef: RefStateObject | undefined
  disabled?: boolean
  loading?: boolean
  passwordError?: Error | null
  showHash?: boolean
  showSource?: boolean
  signatureRequest?: MultisigTransactionResponse
  submittedAt?: string
  transaction: Transaction
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
  onClose?: () => void
  onConfirm?: (formValues: ReviewFormValues) => any
}

function TxConfirmationForm(props: Props) {
  const { onConfirm = () => undefined, onClose } = props

  const classes = useLinkStyles()
  const settings = React.useContext(SettingsContext)
  const { signWithBiometrics } = React.useContext(AccountsContext)
  const { add: addHiddenSender } = React.useContext(HiddenSendersContext)
  const formID = React.useMemo(() => nanoid(), [])
  const [dismissalConfirmationPending, setDismissalConfirmationPending] = React.useState(false)
  const [errors, setErrors] = React.useState<Partial<FormErrors>>({})
  const [formValues, setFormValues] = React.useState<FormValues>({ password: null })
  const [loading, setLoading] = React.useState<boolean>(false)
  const passwordFieldRef = React.useRef<HTMLInputElement | null>(null)
  const { t } = useTranslation()

  // Kept here, as `props.account` can be outdated after a reset
  const [accountUsingPassword, setAccountUsingPassword] = React.useState<string>()
  const [biometricsReset, setBiometricsReset] = React.useState(false)
  const canUseBiometrics = props.account.requiresPassword && props.account.biometricSigning && !props.disabled
  const showBiometrics = canUseBiometrics && accountUsingPassword !== props.account.id

  const passwordError = errors.password || props.passwordError
  const showPasswordField = props.account.requiresPassword && !props.disabled && !showBiometrics

  // What is on the screen, for when the prompt closes. `null` once the form is gone
  const shownProps = React.useRef<Props | null>(null)
  React.useEffect(() => {
    shownProps.current = props
  })
  React.useEffect(
    () => () => {
      shownProps.current = null
    },
    []
  )

  const cancelDismissal = React.useCallback(() => setDismissalConfirmationPending(false), [])
  const requestDismissalConfirmation = React.useCallback(() => setDismissalConfirmationPending(true), [])

  const dismissSignatureRequest = React.useCallback(() => {
    if (!props.signatureRequest) return

    settings.ignoreSignatureRequest(props.signatureRequest.hash)
    setDismissalConfirmationPending(false)

    if (onClose) {
      onClose()
    }
  }, [onClose, props.signatureRequest, settings])

  const setFormValue = <Key extends keyof FormValues>(key: keyof FormValues, value: FormValues[Key]) => {
    setFormValues((prevValues) => ({
      ...prevValues,
      [key]: value
    }))
  }

  const openInStellarExpert = React.useCallback(() => {
    openLink(
      `https://stellar.expert/explorer/${
        props.account.testnet ? "testnet" : "public"
      }/tx/${props.transaction.hash().toString("hex")}`
    )
  }, [props.account.testnet, props.transaction])

  const handleHideSender = React.useCallback(() => {
    const senderAddress = props.transaction.source
    addHiddenSender(senderAddress)
    if (onClose) {
      onClose()
    }
  }, [props.transaction, addHiddenSender, onClose])

  const handleTextFieldChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setFormValue("password", event.target.value),
    []
  )

  const switchToBiometrics = React.useCallback(() => {
    setErrors({})
    setAccountUsingPassword(undefined)
  }, [])
  const switchToPassword = React.useCallback(() => {
    setErrors({})
    setAccountUsingPassword(props.account.id)
  }, [props.account.id])

  const confirmWithBiometrics = React.useCallback(async () => {
    const { account, transaction } = props
    setLoading(true)
    try {
      let signedTransaction: Transaction
      try {
        signedTransaction = await signWithBiometrics(account, transaction)
      } catch (error) {
        if (!isBiometricCanceledError(error) && shownProps.current) {
          const isReset = isBiometricResetError(error)
          setAccountUsingPassword(account.id)
          setBiometricsReset(isReset)
          setErrors({
            password: new Error(
              isReset
                ? t(`account.transaction-review.biometrics.changed.${platformKey}`)
                : t("account.transaction-review.biometrics.failed")
            )
          })
        }
        return
      }

      // Another request can replace this one while the prompt is open. Do not send what is not on the screen anymore
      const shown = shownProps.current
      if (shown?.account.id === account.id && shown.transaction.hash().equals(transaction.hash())) {
        await shown.onConfirm?.({ password: null, signedTransaction })
      }
    } finally {
      if (shownProps.current) {
        setLoading(false)
      }
    }
  }, [props, signWithBiometrics, t])

  const handleFormSubmission = React.useCallback(
    async (event: React.SyntheticEvent) => {
      event.preventDefault()

      if (props.disabled) {
        // Just a precaution; we shouldn't even get here if the component is disabled
        return
      }

      if (showBiometrics) {
        return confirmWithBiometrics()
      }

      if (props.account.requiresPassword && !formValues.password) {
        return setErrors({
          ...errors,
          password: new Error(t("account.transaction-review.validation.password-required"))
        })
      }

      setErrors({})
      setLoading(true)
      try {
        await onConfirm(formValues)
      } catch (error) {
        // re-throw error
        throw error
      } finally {
        setLoading(false)
      }
    },
    [
      props.disabled,
      props.account.requiresPassword,
      confirmWithBiometrics,
      errors,
      formValues,
      onConfirm,
      showBiometrics,
      t
    ]
  )

  const DismissIcon = React.useMemo(() => <CloseIcon style={{ fontSize: "140%" }} />, [])
  const ConfirmIcon = React.useMemo(() => (showBiometrics ? <FingerprintIcon /> : <CheckIcon />), [showBiometrics])

  const isOrderCancellation = props.transaction.operations.every(
    (op) =>
      (op.type === "manageBuyOffer" && BigNumber(op.buyAmount).eq(0)) ||
      (op.type === "manageSellOffer" && BigNumber(op.amount).eq(0))
  )

  React.useEffect(() => {
    if (!showPasswordField) {
      return undefined
    }

    const animationFrame = window.requestAnimationFrame(() => {
      passwordFieldRef.current?.scrollIntoView(false)
    })

    return () => window.cancelAnimationFrame(animationFrame)
  }, [showPasswordField, props.transaction])

  return (
    <form id={formID} noValidate onSubmit={handleFormSubmission}>
      <VerticalLayout>
        <TransactionSummary
          account={props.account}
          canSubmit={!props.disabled}
          showHash={props.showHash === undefined ? props.disabled : props.showHash}
          showSource={props.showSource}
          signatureRequest={props.signatureRequest}
          submittedAt={props.submittedAt}
          testnet={props.account.testnet}
          transaction={props.transaction}
          paymentSummary={props.paymentSummary}
          paymentSummaryIsEstimated={props.paymentSummaryIsEstimated}
        />
        {showPasswordField ? (
          <PasswordField
            autoFocus={import.meta.env.VITE_PLATFORM !== "ios"}
            error={Boolean(passwordError)}
            label={
              passwordError
                ? renderFormFieldError(passwordError, t)
                : t("account.transaction-review.textfield.password.label")
            }
            fullWidth
            // Some errors take two lines, which would cover the field
            InputLabelProps={passwordError ? { shrink: true } : undefined}
            inputRef={passwordFieldRef}
            margin="dense"
            value={formValues.password || ""}
            onChange={handleTextFieldChange}
            style={{ margin: "32px auto 0", maxWidth: 300 }}
          />
        ) : null}
        {showPasswordField && biometricsReset ? (
          <Typography color="textSecondary" style={{ margin: "16px auto 0", maxWidth: 300 }} variant="body2">
            {t(`account.transaction-review.biometrics.turn-on-again.${platformKey}`)}
          </Typography>
        ) : canUseBiometrics ? (
          <Link
            component="button"
            disabled={loading}
            onClick={showBiometrics ? switchToPassword : switchToBiometrics}
            style={{ margin: "24px auto 0" }}
            type="button"
            variant="body1"
          >
            {showBiometrics
              ? t("account.transaction-review.action.use-password")
              : t(`account.transaction-review.action.use-biometrics.${platformKey}`)}
          </Link>
        ) : null}
      </VerticalLayout>
      <Portal target={props.actionsRef && props.actionsRef.element}>
        <DialogActionsBox smallDialog={props.disabled && !props.signatureRequest}>
          {props.signatureRequest ? (
            <ActionButton icon={DismissIcon} onClick={requestDismissalConfirmation}>
              {t("account.transaction-review.action.dismiss")}
            </ActionButton>
          ) : null}
          {props.disabled ? null : (
            <ActionButton
              icon={ConfirmIcon}
              form={formID}
              loading={props.loading || loading}
              type="submit"
            >
              {isOrderCancellation
                ? t("account.transaction-review.action.cancel-order")
                : t("account.transaction-review.action.confirm")}
            </ActionButton>
          )}
          {props.disabled && !props.signatureRequest ? (
            <Box className={classes.linkBox}>
              <Link component="button" className={classes.link} onClick={handleHideSender}>
                <VisibilityOffIcon />
                {t("account.transaction-review.action.hide-sender")}
              </Link>

              <Link component="button" className={classes.link} onClick={openInStellarExpert}>
                <OpenInNewIcon />
                {t("account.transaction-review.action.inspect")}
              </Link>
            </Box>
          ) : null}
        </DialogActionsBox>
      </Portal>
      <DismissalConfirmationDialog
        onCancel={cancelDismissal}
        onConfirm={dismissSignatureRequest}
        open={dismissalConfirmationPending}
      />
    </form>
  )
}

export default React.memo(TxConfirmationForm)
