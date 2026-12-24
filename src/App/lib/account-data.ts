import { deleteAccountData } from "~Generic/lib/cache-db"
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

/** Never rejects, as the account is removed even if this fails */
export async function deleteCachedData(removed: WalletEntry, accounts: WalletEntry[]) {
  try {
    if (isCachedDataUnused(removed, accounts)) {
      await deleteAccountData(removed.accountID)
    }
  } catch (error) {
    trackError(error)
  }
}
