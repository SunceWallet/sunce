import { deleteAccountData } from "~Generic/lib/cache-db"
import { workers } from "~Workers/worker-controller"
import { Account } from "../contexts/accounts"
import { trackError } from "../contexts/notifications"

type WalletEntry = Pick<Account, "accountID" | "id" | "testnet">

/** Only mainnet data is cached. An account can be in the wallet more than once, for example as a co-signer */
export function isCachedDataUnused(removed: WalletEntry, accounts: WalletEntry[]) {
  const isStillUsed = accounts.some(
    account => account.id !== removed.id && !account.testnet && account.accountID === removed.accountID
  )
  return !removed.testnet && !isStillUsed
}

/** Tells the worker which accounts to save */
export async function updateSavedAccounts(accounts: WalletEntry[]) {
  const { netWorker } = await workers
  await netWorker.setWalletAccounts(accounts.filter(account => !account.testnet).map(account => account.accountID))
}

/** Never rejects, as the account is removed even if this fails */
export async function deleteCachedData(removed: WalletEntry, accounts: WalletEntry[]) {
  try {
    if (isCachedDataUnused(removed, accounts)) {
      // First, so that a late reply does not bring it back
      await updateSavedAccounts(accounts.filter(account => account.id !== removed.id))
      await deleteAccountData(removed.accountID)
    }
  } catch (error) {
    trackError(error)
  }
}
