import BigNumber from "big.js"
import { Horizon } from "@stellar/stellar-sdk"
import { AccountData } from "~Generic/lib/account"
import { balancelineToAsset, floorStellarAmount, horizonAssetToAsset } from "~Generic/lib/stellar"

/**
 * Horizon returns every open offer as a sell offer. Same as in the offer list, we treat
 * those selling XLM as buy orders.
 */
export function getOfferFormValues(offer: Horizon.ServerApi.OfferRecord) {
  const buying = horizonAssetToAsset(offer.buying)
  const selling = horizonAssetToAsset(offer.selling)
  // `offer.price` is rounded to 7 decimals, `price_r` is exact
  const { n, d } = offer.price_r

  return selling.isNative()
    ? {
        primaryAction: "buy" as const,
        primaryAsset: buying,
        primaryAmountString: floorStellarAmount(BigNumber(offer.amount).mul(n).div(d)),
        secondaryAsset: selling,
        manualPrice: BigNumber(d).div(n).toFixed()
      }
    : {
        primaryAction: "sell" as const,
        primaryAsset: selling,
        primaryAmountString: offer.amount,
        secondaryAsset: buying,
        manualPrice: BigNumber(n).div(d).toFixed()
      }
}

/** Returns the account data as if the offer was cancelled, since updating an offer frees its balance and reserve. */
export function releaseOffer(accountData: AccountData, offer: Horizon.ServerApi.OfferRecord): AccountData {
  const selling = horizonAssetToAsset(offer.selling)

  return {
    ...accountData,
    balances: accountData.balances.map(balance =>
      balancelineToAsset(balance).equals(selling)
        ? { ...balance, selling_liabilities: BigNumber(balance.selling_liabilities).minus(offer.amount).toFixed(7) }
        : balance
    ),
    subentry_count: accountData.subentry_count - 1
  }
}
