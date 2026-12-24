import { Horizon } from "@stellar/stellar-sdk"
import { trackError } from "~App/contexts/notifications"
import { workers } from "~Workers/worker-controller"
import { AccountDataResponse, prepareAccountData } from "../lib/account"
import { readSnapshots } from "../lib/cache-db"
import { markLoaded, restoreLastChecked } from "../lib/confirmed-accounts"
import { delay } from "../lib/promise"
import { accountDataCache, accountOpenOrdersCache } from "./_caches"

/** Saved data that takes longer than that must not keep the app from loading it */
const RESTORE_TIMEOUT = 2000
let restored: Promise<unknown> = Promise.resolve()

/**
 * Fills the caches with what was saved of the wallet's mainnet accounts. To be called before anything asks for them.
 * Nothing of it is confirmed, and it never replaces what is there already.
 */
export function restoreSnapshots(accountIDs: string[]): void {
  const restoreAccounts = async () => {
    for (const { accountID, fetchedAt, value } of await readSnapshots("account", accountIDs)) {
      const selector = [false, accountID] as const
      if (!accountDataCache.has(selector)) {
        accountDataCache.set(selector, prepareAccountData(accountID, value as AccountDataResponse))
        restoreLastChecked(false, accountID, fetchedAt)
      }
    }
  }
  const restoreOrders = async () => {
    for (const { accountID, value } of await readSnapshots("offers", accountIDs)) {
      const selector = [false, accountID] as const
      if (!accountOpenOrdersCache.has(selector)) {
        accountOpenOrdersCache.set(selector, { offers: value as Horizon.ServerApi.OfferRecord[] })
      }
    }
  }
  restored = Promise.race([Promise.all([restoreAccounts(), restoreOrders()]).catch(trackError), delay(RESTORE_TIMEOUT)])
}

/** Suspends. Only asks the network if nothing was saved */
export function loadAccountData(testnet: boolean, accountID: string): never {
  const selector = [testnet, accountID] as const
  return accountDataCache.suspend(selector, async () => {
    await restored
    const saved = accountDataCache.get(selector)
    if (saved) return saved

    const account = await (await workers).netWorker.fetchAccountData(testnet, accountID)
    // The snapshot may have been read after all, but this replaces it
    markLoaded(testnet, accountID)
    return prepareAccountData(accountID, account)
  })
}

/** Suspends. Only asks the network if nothing was saved */
export function loadOpenOrders(testnet: boolean, accountID: string): never {
  const selector = [testnet, accountID] as const
  return accountOpenOrdersCache.suspend(selector, async () => {
    await restored
    const load = async () => (await workers).netWorker.fetchAccountOpenOrders(testnet, accountID)
    return accountOpenOrdersCache.get(selector) || { offers: await load() }
  })
}
