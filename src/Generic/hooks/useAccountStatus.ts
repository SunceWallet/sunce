import React from "react"
import {
  CONFIRMATION_LIFETIME,
  isConfirmed,
  lastChecked as getLastChecked,
  subscribeToConfirmations
} from "../lib/confirmed-accounts"
import { useForceRerender } from "./util"

/** Re-renders when either value changes, including when the 2 minutes run out */
export function useAccountStatus(accountID: string, testnet: boolean): { confirmed: boolean; lastChecked?: number } {
  const forceRerender = useForceRerender()
  const confirmed = isConfirmed(testnet, accountID)
  const lastChecked = getLastChecked(testnet, accountID)

  React.useEffect(() => {
    const update = () => {
      if (isConfirmed(testnet, accountID) !== confirmed || getLastChecked(testnet, accountID) !== lastChecked) {
        forceRerender()
      }
    }
    // It may have changed since rendering
    update()
    return subscribeToConfirmations(update)
  }, [accountID, confirmed, forceRerender, lastChecked, testnet])

  // Without dependencies, to start again if the timer was too early
  React.useEffect(() => {
    if (confirmed && lastChecked !== undefined) {
      const timer = setTimeout(forceRerender, Math.max(lastChecked + CONFIRMATION_LIFETIME - Date.now(), 0))
      return () => clearTimeout(timer)
    }
  })

  return { confirmed, lastChecked }
}
