import React from "react"
import {
  CONFIRMATION_LIFETIME,
  isConfirmed,
  lastChecked as getLastChecked,
  subscribeToConfirmations
} from "../lib/confirmed-accounts"
import { AccountStatus, getOldestStatus } from "../lib/data-status"
import { useForceRerender, useOnlineStatus } from "./util"

/** An update takes less than that, unless the servers cannot be reached */
export const UPDATING_TIME = 10_000
/** Shorter states are never shown */
export const SETTLE_TIME = 500

/** Confirmed if all of the accounts are, and the oldest time. Re-renders when either value changes, see below */
export function useAccountsStatus(accountIDs: string[], testnet: boolean): AccountStatus {
  const forceRerender = useForceRerender()
  const joinedIDs = accountIDs.join()
  const getStatus = React.useCallback(
    () =>
      getOldestStatus(
        joinedIDs.split(",").map(accountID => ({
          confirmed: isConfirmed(testnet, accountID),
          lastChecked: getLastChecked(testnet, accountID)
        }))
      ),
    [joinedIDs, testnet]
  )
  const { confirmed, lastChecked } = getStatus()

  React.useEffect(() => {
    const update = () => {
      const status = getStatus()
      if (status.confirmed !== confirmed || status.lastChecked !== lastChecked) {
        forceRerender()
      }
    }
    // It may have changed since rendering
    update()
    return subscribeToConfirmations(update)
  }, [confirmed, forceRerender, getStatus, lastChecked])

  // Without dependencies, to start again if the timer was too early
  React.useEffect(() => {
    if (confirmed && lastChecked !== undefined) {
      const timer = setTimeout(forceRerender, Math.max(lastChecked + CONFIRMATION_LIFETIME - Date.now(), 0))
      return () => clearTimeout(timer)
    }
  })

  return { confirmed, lastChecked }
}

/** Also tells if the accounts are probably being updated right now */
export function useUpdateStatus(accountIDs: string[], testnet: boolean) {
  const { confirmed, lastChecked } = useAccountsStatus(accountIDs, testnet)
  const { isOnline } = useOnlineStatus()
  const [isUpdating, setIsUpdating] = React.useState(true)

  React.useEffect(() => {
    if (!confirmed && isOnline) {
      setIsUpdating(true)
      const timer = setTimeout(() => setIsUpdating(false), UPDATING_TIME)
      return () => clearTimeout(timer)
    }
  }, [confirmed, isOnline])

  return { confirmed, isOnline, isUpdating: !confirmed && isOnline && isUpdating, lastChecked }
}

/** Re-renders when either value changes, including when the 2 minutes run out */
export function useAccountStatus(accountID: string, testnet: boolean): AccountStatus {
  return useAccountsStatus([accountID], testnet)
}
