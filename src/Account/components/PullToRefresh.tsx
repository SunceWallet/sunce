import React from "react"
import { useTranslation } from "react-i18next"
import CircularProgress from "@material-ui/core/CircularProgress"
import Paper from "@material-ui/core/Paper"
import Zoom from "@material-ui/core/Zoom"
import { Account } from "~App/contexts/accounts"
import { trackError } from "~App/contexts/notifications"
import { SETTLE_TIME, UPDATING_TIME, useUpdateStatus } from "~Generic/hooks/useAccountStatus"
import { useSettledValue } from "~Generic/hooks/util"
import { workers } from "~Workers/worker-controller"

const INDICATOR_SIZE = 40
/** How far the indicator has to come down */
const PULL_THRESHOLD = 64
const MAX_PULL = 96
/** The indicator is slower than the finger */
const PULL_RATIO = 0.5
/** The worker ignores requests that soon after the last refresh */
const REFRESH_INTERVAL = 1000

/** Returns how far the indicator has been pulled down */
function usePullGesture(scrollerRef: React.RefObject<HTMLElement>, disabled: boolean, onRefresh: () => void): number {
  const [pull, setPull] = React.useState(0)

  React.useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || disabled) return

    let start: Touch | undefined
    let currentPull = 0

    const update = (newPull: number) => {
      currentPull = newPull
      setPull(newPull)
    }
    const cancel = () => {
      start = undefined
      update(0)
    }
    const handleStart = (event: TouchEvent) => {
      cancel()
      if (event.touches.length === 1 && scroller.scrollTop <= 0) {
        start = event.touches[0]
      }
    }
    const handleMove = (event: TouchEvent) => {
      if (!start) return
      const x = event.touches[0].clientX - start.clientX
      const y = event.touches[0].clientY - start.clientY

      // The browser is scrolling already if it cannot be cancelled
      if (!event.cancelable || (currentPull === 0 && y <= Math.abs(x))) {
        cancel()
      } else {
        event.preventDefault()
        update(Math.min(Math.max(y * PULL_RATIO, 0), MAX_PULL))
      }
    }
    const handleEnd = () => {
      if (currentPull >= PULL_THRESHOLD) {
        onRefresh()
      }
      cancel()
    }

    scroller.addEventListener("touchstart", handleStart, { passive: true })
    scroller.addEventListener("touchmove", handleMove, { passive: false })
    scroller.addEventListener("touchend", handleEnd)
    scroller.addEventListener("touchcancel", cancel)
    return () => {
      scroller.removeEventListener("touchstart", handleStart)
      scroller.removeEventListener("touchmove", handleMove)
      scroller.removeEventListener("touchend", handleEnd)
      scroller.removeEventListener("touchcancel", cancel)
      setPull(0)
    }
  }, [disabled, onRefresh, scrollerRef])

  return pull
}

interface PullToRefreshProps {
  account: Account
  /** Updates in the background still show */
  disabled?: boolean
  scrollerRef: React.RefObject<HTMLElement>
}

/** To be placed right above the scroller. Also the indicator for updates that nobody asked for */
function PullToRefresh(props: PullToRefreshProps) {
  const { accountID, testnet } = props.account
  const { t } = useTranslation()
  const { isOnline, isUpdating, lastChecked } = useUpdateStatus([accountID], testnet)
  // Without any data there is a placeholder, which has its own spinner
  const isUpdateShown = useSettledValue(isUpdating && lastChecked !== undefined, false, SETTLE_TIME)
  const [pulledAt, setPulledAt] = React.useState<number>()

  const refresh = React.useCallback(() => {
    setPulledAt(Date.now())
    workers.then(({ netWorker }) => netWorker.refreshAccount(testnet, accountID)).catch(trackError)
  }, [accountID, testnet])

  const isAnswered =
    pulledAt !== undefined && (!isOnline || (lastChecked !== undefined && lastChecked > pulledAt - REFRESH_INTERVAL))

  React.useEffect(() => {
    if (pulledAt !== undefined) {
      const end = pulledAt + (isAnswered ? SETTLE_TIME : UPDATING_TIME)
      const timer = setTimeout(() => setPulledAt(undefined), Math.max(end - Date.now(), 0))
      return () => clearTimeout(timer)
    }
  }, [isAnswered, pulledAt])

  const isRefreshing = pulledAt !== undefined || isUpdateShown
  const pull = usePullGesture(props.scrollerRef, Boolean(props.disabled) || isRefreshing, refresh)
  const position = isRefreshing ? PULL_THRESHOLD : pull

  return (
    <div style={{ flexShrink: 0, height: 0, position: "relative", zIndex: 2 }}>
      <div
        style={{
          display: "flex",
          height: MAX_PULL + INDICATOR_SIZE,
          justifyContent: "center",
          overflow: "hidden",
          pointerEvents: "none",
          position: "absolute",
          width: "100%"
        }}
      >
        <div
          style={{
            transform: `translateY(${position - INDICATOR_SIZE - 8}px)`,
            transition: pull > 0 ? undefined : "transform 0.2s"
          }}
        >
          <Zoom in={position > 0} unmountOnExit>
            <Paper
              data-refresh-indicator
              elevation={4}
              style={{
                alignItems: "center",
                borderRadius: "50%",
                display: "flex",
                height: INDICATOR_SIZE,
                justifyContent: "center",
                width: INDICATOR_SIZE
              }}
            >
              {isRefreshing ? (
                <CircularProgress aria-label={t("generic.data-status.updating")} size={24} />
              ) : (
                <CircularProgress
                  aria-hidden
                  size={24}
                  style={{ opacity: pull >= PULL_THRESHOLD ? 1 : 0.5 }}
                  value={Math.min(pull / PULL_THRESHOLD, 1) * 100}
                  variant="static"
                />
              )}
            </Paper>
          </Zoom>
        </div>
      </div>
    </div>
  )
}

export default React.memo(PullToRefresh)
