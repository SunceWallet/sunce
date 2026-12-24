import React from "react"
import { useTranslation } from "react-i18next"
import { Account } from "~App/contexts/accounts"
import { trackError } from "~App/contexts/notifications"
import { useAccountStatus } from "../hooks/useAccountStatus"
import { useNetWorker } from "../hooks/workers"
import { ActionButton } from "./DialogActions"

type AccountRef = Pick<Account, "accountID" | "testnet">

/**
 * For everything that leads to a new transaction of the account. Returns why that is not possible now, or `undefined`.
 * Also has the account refreshed if it is not possible at first.
 */
export function useBlockedReason({ accountID, testnet }: AccountRef): string | undefined {
  const { confirmed } = useAccountStatus(accountID, testnet)
  const isConfirmedRef = React.useRef(confirmed)
  const netWorker = useNetWorker()
  const { t } = useTranslation()

  React.useEffect(() => {
    if (!isConfirmedRef.current && navigator.onLine !== false) {
      netWorker.refreshAccount(testnet, accountID).catch(trackError)
    }
  }, [accountID, netWorker, testnet])

  return confirmed ? undefined : t("generic.error.unconfirmed-account-error")
}

/** An ActionButton that is disabled, and says why, while the data of the account is not up to date */
export function AccountActionButton(props: { account: AccountRef } & React.ComponentProps<typeof ActionButton>) {
  const { account, ...buttonProps } = props
  const blockedReason = useBlockedReason(account)

  return <ActionButton {...buttonProps} disabled={props.disabled || Boolean(blockedReason)} title={blockedReason} />
}
