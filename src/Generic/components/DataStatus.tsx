import React from "react"
import { useTranslation } from "react-i18next"
import Typography from "@material-ui/core/Typography"
import { SETTLE_TIME, useUpdateStatus } from "../hooks/useAccountStatus"
import { useForceRerender, useSettledValue } from "../hooks/util"
import { getStatusText } from "../lib/data-status"

const AGE_REFRESH_INTERVAL = 10_000

const visuallyHidden: React.CSSProperties = {
  clip: "rect(0 0 0 0)",
  height: 1,
  overflow: "hidden",
  position: "absolute",
  whiteSpace: "nowrap",
  width: 1
}

/** False if a dialog covers the line */
export function isDataStatusVisible(): boolean {
  const line = document.querySelector("[data-status-line]")
  return line !== null && line.closest("[aria-hidden=true]") === null
}

/** Always rendered, as screen readers only announce changes of an element that they know */
export function DataStatusLine(props: { text: string; visuallyHidden?: boolean }) {
  return (
    <Typography
      align="center"
      component="div"
      data-status-line
      role="status"
      style={props.visuallyHidden ? visuallyHidden : { flexShrink: 0, padding: props.text ? "6px 24px" : 0 }}
      variant="body2"
    >
      {props.text}
    </Typography>
  )
}

interface DataStatusProps {
  accountIDs: string[]
  /** For pages with another indicator. Screen readers still announce updates */
  hideUpdating?: boolean
  testnet: boolean
}

/** Says how old the oldest data of the accounts is, unless all of it is up to date */
function DataStatus(props: DataStatusProps) {
  const status = useUpdateStatus(props.accountIDs, props.testnet)
  const { confirmed } = status
  const forceRerender = useForceRerender()
  const { t } = useTranslation()

  const shownText = useSettledValue(getStatusText(status, Date.now(), t), "", SETTLE_TIME)
  const isHidden = props.hideUpdating && shownText === t("generic.data-status.updating")

  React.useEffect(() => {
    if (!confirmed) {
      const timer = setInterval(forceRerender, AGE_REFRESH_INTERVAL)
      return () => clearInterval(timer)
    }
  }, [confirmed, forceRerender])

  return <DataStatusLine text={shownText} visuallyHidden={isHidden} />
}

export default React.memo(DataStatus)
