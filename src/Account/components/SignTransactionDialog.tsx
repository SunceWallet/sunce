import React from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { FeeBumpTransaction, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"
import TextField from "@material-ui/core/TextField"
import { Account } from "~App/contexts/accounts"
import { trackError } from "~App/contexts/notifications"
import { AccountActionButton } from "~Generic/components/AccountActionButton"
import { DialogActionsBox } from "~Generic/components/DialogActions"
import MainTitle from "~Generic/components/MainTitle"
import TestnetBadge from "~Generic/components/TestnetBadge"
import { hasSigned } from "~Generic/lib/transaction"
import DialogBody from "~Layout/components/DialogBody"
import TransactionSender, { SendTransaction } from "~Transaction/components/TransactionSender"

const formID = "sign-transaction-form"

interface Props {
  account: Account
  onClose: () => void
}

function SignTransactionForm(props: Props & { sendTransaction: SendTransaction }) {
  const { account, sendTransaction } = props
  const { t } = useTranslation()
  const form = useForm<{ xdr: string }>({ defaultValues: { xdr: "" } })

  // The XDR does not tell its network
  const parse = (xdr: string) =>
    TransactionBuilder.fromXDR(xdr.trim(), account.testnet ? Networks.TESTNET : Networks.PUBLIC)

  const validate = (xdr: string) => {
    try {
      const transaction = parse(xdr)
      if (transaction instanceof FeeBumpTransaction) return t("account.sign-transaction.validation.fee-bump")
      // The review would have nothing to confirm
      return !hasSigned(transaction, account.publicKey) || t("account.sign-transaction.validation.already-signed")
    } catch (error) {
      return t("account.sign-transaction.validation.invalid-xdr")
    }
  }

  const review = ({ xdr }: { xdr: string }) => {
    // Rejects without an error when the review is closed
    sendTransaction(parse(xdr) as Transaction).catch(trackError)
  }

  return (
    <DialogBody
      actions={
        <DialogActionsBox desktopStyle={{ marginTop: 32 }}>
          <AccountActionButton account={account} form={formID} type="submit">
            {t("account.sign-transaction.action.review")}
          </AccountActionButton>
        </DialogActionsBox>
      }
      top={
        <MainTitle
          onBack={props.onClose}
          title={
            <span>
              {t("account.sign-transaction.title")}
              {account.testnet ? <TestnetBadge style={{ marginLeft: 8 }} /> : null}
            </span>
          }
        />
      }
    >
      <form id={formID} noValidate onSubmit={form.handleSubmit(review)}>
        <TextField
          autoFocus={import.meta.env.VITE_PLATFORM !== "ios"}
          error={Boolean(form.errors.xdr)}
          fullWidth
          helperText={form.errors.xdr?.message}
          id="transaction-xdr"
          inputProps={{ autoCapitalize: "off", autoCorrect: "off", spellCheck: false }}
          inputRef={form.register({ validate })}
          label={t("account.sign-transaction.field.xdr")}
          margin="normal"
          multiline
          name="xdr"
          rows={6}
          rowsMax={16}
          variant="outlined"
        />
      </form>
    </DialogBody>
  )
}

function SignTransactionDialog(props: Props) {
  return (
    <TransactionSender account={props.account} onSubmissionCompleted={props.onClose}>
      {({ sendTransaction }) => <SignTransactionForm {...props} sendTransaction={sendTransaction} />}
    </TransactionSender>
  )
}

export default React.memo(SignTransactionDialog)
