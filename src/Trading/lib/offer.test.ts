import BigNumber from "big.js"
import { Asset, Horizon, Keypair, Operation } from "@stellar/stellar-sdk"
import { describe, expect, test } from "vitest"
import { AccountData } from "~Generic/lib/account"
import { getAccountMinimumBalance, getSpendableBalance } from "~Generic/lib/stellar"
import { getOfferAmounts, getOfferFormValues, releaseOffer } from "./offer"

const issuer = Keypair.random().publicKey()
const token = new Asset("TOK", issuer)
const native = { asset_type: "native" }
const credit = { asset_type: "credit_alphanum4", asset_code: "TOK", asset_issuer: issuer }

function createOffer(selling: object, buying: object, amount: string, n: number, d: number) {
  const price = BigNumber(n).div(d).toFixed(7)
  return { id: "123", amount, buying, price, price_r: { n, d }, selling } as Horizon.ServerApi.OfferRecord
}

describe("getOfferAmounts", () => {
  test("denotes the price in the asset that is not bought or sold", () => {
    const offer = createOffer(native, credit, "450.0000000", 1, 3)
    const format = (action: "buy" | "sell") =>
      Object.values(getOfferAmounts(offer, action)).map(value => value.toFixed(7))

    expect(format("buy")).toEqual(["150.0000000", "3.0000000", "450.0000000"])
    expect(format("sell")).toEqual(["150.0000000", "0.3333333", "450.0000000"])
  })
})

describe("getOfferFormValues", () => {
  test("opens an offer selling a token as sell order", () => {
    expect(getOfferFormValues(createOffer(credit, native, "10.5000000", 5, 2))).toEqual({
      primaryAction: "sell",
      primaryAsset: token,
      primaryAmountString: "10.5000000",
      secondaryAsset: Asset.native(),
      manualPrice: "2.5"
    })
  })

  test("opens an offer selling XLM as buy order", () => {
    expect(getOfferFormValues(createOffer(native, credit, "500.0000000", 1, 5))).toEqual({
      primaryAction: "buy",
      primaryAsset: token,
      primaryAmountString: "100.0000000",
      secondaryAsset: Asset.native(),
      manualPrice: "5"
    })
  })

  test("never costs more than the offer when rounding the amount to buy", () => {
    const { manualPrice, primaryAmountString } = getOfferFormValues(createOffer(native, credit, "0.0000005", 2, 3))
    expect(BigNumber(primaryAmountString).mul(manualPrice).lte("0.0000005")).toBe(true)
  })

  test.each([
    [1, 3],
    [7, 3],
    [1, 30000000],
    [30000000, 1],
    [6172839, 5000000]
  ])("keeps the exact price %i/%i", (n, d) => {
    const sell = getOfferFormValues(createOffer(credit, native, "1", n, d))
    const sellPrice = Operation.manageSellOffer({
      amount: "1",
      buying: sell.secondaryAsset,
      offerId: "123",
      price: sell.manualPrice,
      selling: sell.primaryAsset
    })
    expect(readPrice(sellPrice)).toEqual([n, d])

    const buy = getOfferFormValues(createOffer(native, credit, "1", n, d))
    const buyPrice = Operation.manageBuyOffer({
      buyAmount: "1",
      buying: buy.primaryAsset,
      offerId: "123",
      price: buy.manualPrice,
      selling: buy.secondaryAsset
    })
    expect(readPrice(buyPrice)).toEqual([d, n])
  })
})

function readPrice(operation: ReturnType<typeof Operation.manageSellOffer | typeof Operation.manageBuyOffer>) {
  const price = (operation.body().value() as any).price()
  return [price.n(), price.d()]
}

describe("releaseOffer", () => {
  const accountData = ({
    balances: [
      { ...credit, balance: "100.0000000", buying_liabilities: "0", selling_liabilities: "100.0000000" },
      { ...native, balance: "20.0000000", buying_liabilities: "0", selling_liabilities: "18.0000000" }
    ],
    subentry_count: 2
  } as unknown) as AccountData

  const getSpendable = (data: AccountData) =>
    data.balances.map(balance => getSpendableBalance(getAccountMinimumBalance(data), balance as any).toFixed())

  test("makes the balance and reserve of the offer spendable again", () => {
    expect(getSpendable(accountData)).toEqual(["0", "0"])
    expect(getSpendable(releaseOffer(accountData, createOffer(credit, native, "60", 1, 1)))).toEqual(["60", "0.5"])
    expect(getSpendable(releaseOffer(accountData, createOffer(native, credit, "18", 1, 1)))).toEqual(["0", "18.5"])
  })
})
