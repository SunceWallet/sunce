import { Horizon } from "@stellar/stellar-sdk"

// Horizon.BalanceLine without Horizon.HorizonApi.BalanceLineLiquidityPool
export type BalanceLine = Horizon.HorizonApi.BalanceLineAsset | Horizon.HorizonApi.BalanceLineNative

/** The JSON that Horizon sends, not the class `Horizon.AccountResponse` that the SDK makes of it */
export type AccountDataResponse = Horizon.HorizonApi.AccountResponse & { home_domain?: string }

export interface AccountData {
  account_id: Horizon.HorizonApi.AccountResponse["account_id"]
  balances: BalanceLine[]
  data_attr: Horizon.HorizonApi.AccountResponse["data"]
  flags: Horizon.HorizonApi.AccountResponse["flags"]
  home_domain?: string
  id: string
  inflation_destination?: string
  paging_token: Horizon.HorizonApi.AccountResponse["paging_token"]
  signers: Horizon.HorizonApi.AccountSigner[]
  subentry_count: number
  thresholds: Horizon.HorizonApi.AccountThresholds
}

export const createEmptyAccountData = (accountID: string): AccountData => ({
  account_id: accountID,
  balances: [],
  data_attr: {},
  flags: {
    auth_immutable: false,
    auth_required: false,
    auth_revocable: false,
    auth_clawback_enabled: false
  },
  id: accountID,
  paging_token: "",
  signers: [],
  subentry_count: 0,
  thresholds: {
    low_threshold: 0,
    med_threshold: 0,
    high_threshold: 0
  }
})

/** What the screens use, from what the server or a snapshot says. `null` if the account does not exist */
export function prepareAccountData(accountID: string, account: AccountDataResponse | null): AccountData {
  return account
    ? {
        ...account,
        balances: account.balances.filter(
          (balance): balance is BalanceLine => balance.asset_type !== "liquidity_pool_shares"
        ),
        data_attr: account.data
      }
    : createEmptyAccountData(accountID)
}
