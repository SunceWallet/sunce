import React from "react"
import { type AccountRecord, fetchWellknownAccounts } from "~/Generic/lib/stellar-expert"
import { type AssetRecord, fetchAllAssets } from "~/Generic/lib/stellar-ticker"
import { isLoadError, tickerAssetsCache, wellKnownAccountsCache } from "./_caches"
import { useForceRerender } from "./util"

export { AccountRecord, AssetRecord }

export function useTickerAssets(testnet: boolean) {
  const fetchAssets = () => fetchAllAssets(testnet)
  return tickerAssetsCache.get(testnet) || tickerAssetsCache.suspend(testnet, fetchAssets)
}

const noAccounts: AccountRecord[] = []

/** The list is empty while it is loading, and if that fails. Nothing else should break without it */
export function useWellKnownAccounts(testnet: boolean) {
  let accounts: AccountRecord[]

  const forceRerender = useForceRerender()
  // Stays true while loading again after a failure
  const failedRef = React.useRef(false)
  const fetchAccounts = () => fetchWellknownAccounts(testnet)

  try {
    accounts = wellKnownAccountsCache.get(testnet) || wellKnownAccountsCache.suspend(testnet, fetchAccounts)
    failedRef.current = false
  } catch (thrown: any) {
    if (thrown && typeof thrown.then === "function") {
      // Promise thrown to suspend component – prevent suspension
      accounts = noAccounts
      // The cache reports the error already
      thrown.then(forceRerender, forceRerender)
    } else if (isLoadError(thrown)) {
      accounts = noAccounts
      failedRef.current = true
    } else {
      throw thrown
    }
  }

  const failed = failedRef.current
  const wellknownAccounts = React.useMemo(() => {
    return {
      accounts,
      failed,
      lookup(publicKey: string): AccountRecord | undefined {
        return accounts.find(account => account.address === publicKey)
      }
    }
  }, [accounts, failed])

  return wellknownAccounts
}
