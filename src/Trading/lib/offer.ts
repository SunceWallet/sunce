import BigNumber from "big.js"
import { Horizon } from "@stellar/stellar-sdk"
import { AccountData } from "~Generic/lib/account"
import { balancelineToAsset, floorStellarAmount, horizonAssetToAsset } from "~Generic/lib/stellar"

/**
 * Horizon returns every open offer as a sell offer. We use the philosophy "i never 'sell XLM',
 * 'i buy the <other asset>'", so those selling XLM are treated as buy orders.
 */
export const getOfferAction = (offer: Horizon.ServerApi.OfferRecord) =>
  horizonAssetToAsset(offer.selling).isNative() ? ("buy" as const) : ("sell" as const)

/** The price is denoted per unit of the asset that is bought or sold, according to `action`. */
export function getOfferAmounts(offer: Horizon.ServerApi.OfferRecord, action: "buy" | "sell") {
  // `offer.price` is rounded to 7 decimals, `price_r` is exact
  const { n, d } = offer.price_r

  return {
    buyAmount: BigNumber(offer.amount).mul(n).div(d),
    price: action === "buy" ? BigNumber(d).div(n) : BigNumber(n).div(d),
    sellAmount: BigNumber(offer.amount)
  }
}

export function getOfferFormValues(offer: Horizon.ServerApi.OfferRecord) {
  const buying = horizonAssetToAsset(offer.buying)
  const selling = horizonAssetToAsset(offer.selling)
  const primaryAction = getOfferAction(offer)
  const { buyAmount, price, sellAmount } = getOfferAmounts(offer, primaryAction)

  return {
    primaryAction,
    primaryAsset: primaryAction === "buy" ? buying : selling,
    primaryAmountString: floorStellarAmount(primaryAction === "buy" ? buyAmount : sellAmount),
    secondaryAsset: primaryAction === "buy" ? selling : buying,
    manualPrice: price.toFixed()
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
