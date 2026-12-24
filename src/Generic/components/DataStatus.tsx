import React from "react"
import { useTranslation } from "react-i18next"
import Typography from "@material-ui/core/Typography"
import { useAccountsStatus } from "../hooks/useAccountStatus"
import { useForceRerender, useOnlineStatus } from "../hooks/util"
import { getStatusText } from "../lib/data-status"

/** An update takes less than that, unless the servers cannot be reached */
const UPDATING_TIME = 10_000
/** Shorter states are never shown */
const SETTLE_TIME = 500
const AGE_REFRESH_INTERVAL = 10_000

/** False if a dialog covers the line */
export function isDataStatusVisible(): boolean {
  const line = document.querySelector("[data-status-line]")
  return line !== null && line.closest("[aria-hidden=true]") === null
}

/** Always rendered, as screen readers only announce changes of an element that they know */
export function DataStatusLine(props: { text: string }) {
  return (
    <Typography
      align="center"
      component="div"
      data-status-line
      role="status"
      style={{ flexShrink: 0, padding: props.text ? "6px 24px" : 0 }}
      variant="body2"
    >
      {props.text}
    </Typography>
  )
}

/** Says how old the oldest data of the accounts is, unless all of it is up to date */
function DataStatus(props: { accountIDs: string[]; testnet: boolean }) {
  const { confirmed, lastChecked } = useAccountsStatus(props.accountIDs, props.testnet)
  const { isOnline } = useOnlineStatus()
  const [isUpdating, setIsUpdating] = React.useState(true)
  const [shownText, setShownText] = React.useState("")
  const forceRerender = useForceRerender()
  const { t } = useTranslation()

  const text = getStatusText({ confirmed, isOnline, isUpdating, lastChecked }, Date.now(), t)

  React.useEffect(() => {
    if (!confirmed && isOnline) {
      setIsUpdating(true)
      const timer = setTimeout(() => setIsUpdating(false), UPDATING_TIME)
      return () => clearTimeout(timer)
    }
  }, [confirmed, isOnline])

  React.useEffect(() => {
    if (!confirmed) {
      const timer = setInterval(forceRerender, AGE_REFRESH_INTERVAL)
      return () => clearInterval(timer)
    }
  }, [confirmed, forceRerender])

  React.useEffect(() => {
    const timer = setTimeout(() => setShownText(text), SETTLE_TIME)
    return () => clearTimeout(timer)
  }, [text])

  return <DataStatusLine text={shownText} />
}

export default React.memo(DataStatus)
