import assert from "node:assert/strict"
import { Horizon, StrKey } from "@stellar/stellar-sdk"
import BigNumber from "big.js"
import {
  createDeleteOfferOperation,
  getOfferAmounts,
  getOfferEditorState,
  getOfferOperationPrice
} from "../src/Trading/lib/offer"

const xlm = { asset_type: "native" } as const
const token = {
  asset_type: "credit_alphanum4",
  asset_code: "TOK",
  asset_issuer: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1))
} as const
const offer: Horizon.ServerApi.OfferRecord = {
  _links: { self: { href: "" } },
  id: "42",
  paging_token: "42",
  last_modified_ledger: 1,
  last_modified_time: "",
  seller: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2)),
  selling: xlm,
  buying: token,
  amount: "10.0000000",
  price: "2.0000000",
  price_r: { n: 2, d: 1 }
}

const buy = getOfferEditorState(offer.seller, offer)
assert.equal(buy.primaryAction, "buy")
assert.equal(buy.primaryAsset.getCode(), "TOK")
assert.equal(buy.secondaryAsset.getCode(), "XLM")
assert.equal(buy.primaryAmountString, "20.0000000")
assert.equal(BigNumber(buy.primaryAmountString).mul(buy.price).toFixed(7), offer.amount, "Buying 20 TOK must cost 10 XLM")
assert.equal(buy.price, "0.5")

const sell = getOfferEditorState(offer.seller, { ...offer, selling: token, buying: xlm })
assert.equal(sell.primaryAction, "sell")
assert.equal(sell.primaryAmountString, offer.amount)
assert.equal(sell.price, "2")

// Horizon rounds the decimal price to seven places. The editor must use its exact fraction.
const third = getOfferEditorState(offer.seller, { ...offer, price: "3.0000000", price_r: { n: 3, d: 1 } })
assert.deepEqual(getOfferOperationPrice(BigNumber(third.price), third), { n: 1, d: 3 })
assert.equal(getOfferOperationPrice(BigNumber("0.4"), third), "0.4000000")

const rounded = getOfferEditorState(offer.seller, {
  ...offer,
  amount: "30.0000000",
  price: "0.3333333",
  price_r: { n: 1, d: 3 }
})
assert.equal(rounded.primaryAmountString, "10.0000000")
assert.equal(rounded.price, "3")

const deletion = createDeleteOfferOperation(buy).body().manageBuyOfferOp()
assert.equal(deletion.offerId().toString(), offer.id)
assert.equal(deletion.buyAmount().toString(), "0")
assert.deepEqual([deletion.price().n(), deletion.price().d()], [1, 2])

const pending = { ...offer, id: "0", price_r: { n: 1, d: 1 } }
assert.deepEqual(getOfferAmounts(pending), { buying: "20.0000000", selling: "10.0000000" })
assert.deepEqual(getOfferAmounts({ ...pending, seller: "" }), { buying: "10.0000000", selling: "20.0000000" })
