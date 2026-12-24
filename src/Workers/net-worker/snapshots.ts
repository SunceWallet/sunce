import { saveSnapshot, SnapshotType } from "~Generic/lib/cache-db"

let walletAccounts = new Set<string>()
let markAsKnown: () => void
const known = new Promise<void>(resolve => (markAsKnown = resolve))

/** Only these accounts are saved */
export function setWalletAccounts(mainnetAccountIDs: string[]): void {
  walletAccounts = new Set(mainnetAccountIDs)
  markAsKnown()
}

/** Waits until the wallet's accounts are known */
export async function isWalletAccount(accountID: string): Promise<boolean> {
  await known
  return walletAccounts.has(accountID)
}

/** Saves nothing for testnet or other people's accounts, or if we don't know how old the value is */
export function saveWalletSnapshot(
  type: SnapshotType,
  testnet: boolean,
  accountID: string,
  value: unknown,
  ledger: number | undefined
): void {
  if (!testnet && ledger !== undefined && walletAccounts.has(accountID)) {
    saveSnapshot({ type, accountID, value, fetchedAt: Date.now(), ledger })
  }
}
