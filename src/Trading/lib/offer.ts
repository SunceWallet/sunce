import BigNumber from "big.js"
import { Asset, Horizon, Operation } from "@stellar/stellar-sdk"
import { horizonAssetToAsset } from "~Generic/lib/stellar"

export interface OfferEditorState {
  offerId: string | number
  price: string
  priceRatio: Horizon.HorizonApi.PriceRShorthand
  primaryAction: "buy" | "sell"
  primaryAmountString: string
  primaryAsset: Asset
  secondaryAsset: Asset
}

export function getOfferAmounts(offer: Horizon.ServerApi.OfferRecord) {
  // The optimistic update uses id 0, a placeholder price_r and an empty seller for buy operations.
  if (String(offer.id) === "0") {
    const total = BigNumber(offer.amount).mul(offer.price).toFixed(7)
    return offer.seller ? { buying: total, selling: offer.amount } : { buying: offer.amount, selling: total }
  }

  const { n, d } = offer.price_r
  return { buying: BigNumber(offer.amount).mul(n).div(d).toFixed(7), selling: offer.amount }
}

export function getOfferEditorState(accountPublicKey: string, offer: Horizon.ServerApi.OfferRecord): OfferEditorState {
  const buying = horizonAssetToAsset(offer.buying)
  const selling = horizonAssetToAsset(offer.selling)
  const isBuy = offer.seller !== accountPublicKey || selling.isNative()

  // Horizon quotes buying per selling. ManageBuyOffer quotes selling per buying.
  const { n, d } = offer.price_r
  const priceRatio = isBuy ? { n: d, d: n } : offer.price_r
  return {
    offerId: offer.id,
    price: BigNumber(priceRatio.n).div(priceRatio.d).toFixed(),
    priceRatio,
    primaryAction: isBuy ? "buy" : "sell",
    primaryAmountString: isBuy ? getOfferAmounts(offer).buying : offer.amount,
    primaryAsset: isBuy ? buying : selling,
    secondaryAsset: isBuy ? selling : buying
  }
}

export function getOfferOperationPrice(price: BigNumber, offer?: OfferEditorState) {
  // Editing only the amount must not round the original price to seven decimal places.
  return offer && price.eq(offer.price) ? offer.priceRatio : price.toFixed(7)
}

export function createDeleteOfferOperation(offer: OfferEditorState) {
  const { offerId, primaryAsset, secondaryAsset, priceRatio: price } = offer
  return offer.primaryAction === "buy"
    ? Operation.manageBuyOffer({ offerId, price, buying: primaryAsset, selling: secondaryAsset, buyAmount: "0" })
    : Operation.manageSellOffer({ offerId, price, buying: secondaryAsset, selling: primaryAsset, amount: "0" })
}
