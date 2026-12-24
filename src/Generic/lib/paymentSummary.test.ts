import { Account, Asset, Keypair, MuxedAccount, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { describe, expect, test } from "vitest"
import type { BalanceEffect } from "./cache-db"
import { getExactAmounts, getPaymentSummary, PaymentSummary } from "./paymentSummary"
import { stringifyAsset } from "./stellar"

const [sender, wallet, signer, other] = Array.from({ length: 4 }, () => Keypair.random().publicKey())
const token = new Asset("TOK", sender)
const muxedWallet = new MuxedAccount(new Account(wallet, "0"), "42").accountId()

function batch(...operations: ReturnType<typeof Operation.payment>[]) {
  const builder = new TransactionBuilder(new Account(sender, "0"), { fee: "100", networkPassphrase: Networks.TESTNET })
  operations.forEach(operation => builder.addOperation(operation))
  return builder.setTimeout(0).build()
}

function amounts(account: string, tx: ReturnType<typeof batch>) {
  return getPaymentSummary(account, tx).map(item => [item.asset.getCode(), item.balanceChange.toString()])
}

describe("getPaymentSummary", () => {
  test.each([
    ["plain", wallet],
    ["muxed", muxedWallet]
  ])("sums batch payments per account (%s destination)", (_, destination) => {
    const tx = batch(
      Operation.payment({ destination: other, asset: token, amount: "34.5" }),
      Operation.payment({ destination, asset: token, amount: "0.2" }),
      Operation.payment({ destination, asset: token, amount: "0.3" }),
      Operation.payment({ destination: other, asset: Asset.native(), amount: "1" })
    )
    expect(amounts(wallet, tx)).toEqual([["TOK", "0.5"]])
    expect(amounts(signer, tx)).toEqual([])
    expect(amounts(sender, tx)).toEqual([
      ["TOK", "-35"],
      ["XLM", "-1"]
    ])
  })

  const self = Operation.payment({ source: muxedWallet, destination: wallet, asset: token, amount: "0.5" })
  const unrelated = Operation.payment({ destination: other, asset: token, amount: "34.5" })

  test.each([
    ["alone", batch(self)],
    ["next to an unrelated payment", batch(self, unrelated)]
  ])("reports a self-payment %s", (_, tx) => {
    const summary = getPaymentSummary(wallet, tx)
    expect(summary.map(item => [item.balanceChange.toString(), item.selfPaymentAmount?.toString()])).toEqual([
      ["0", "0.5"]
    ])
  })

  test("reports only the balance change when a self-payment is mixed with a received payment", () => {
    const mixed = batch(self, unrelated, Operation.payment({ destination: wallet, asset: token, amount: "2" }))
    const [received] = getPaymentSummary(wallet, mixed)
    expect(received.balanceChange.toString()).toBe("2")
    expect(received.selfPaymentAmount).toBeUndefined()
  })
})

describe("getExactAmounts", () => {
  const tokenID = stringifyAsset(token)
  const change = (operation: number, amount: string, asset = "XLM"): BalanceEffect => ({
    operation,
    amounts: [{ asset, amount }]
  })
  /** Sells XLM for TOK */
  const trade = (operation: number, sold: string, bought: string): BalanceEffect => ({
    operation,
    offerID: "1",
    amounts: [
      { asset: "XLM", amount: `-${sold}` },
      { asset: tokenID, amount: bought }
    ]
  })
  const list = (summary: PaymentSummary) =>
    summary.map(({ asset, balanceChange }) => [asset.getCode(), balanceChange.toString()])
  const exact = (effects: BalanceEffect[], tx?: ReturnType<typeof batch>) => {
    const { fills, payments, total } = getExactAmounts(wallet, effects, tx)
    return {
      fills: fills.map(({ bought, sold }) =>
        [sold, bought].map(({ amount, asset }) => `${amount.toString()} ${asset.getCode()}`).join(" for ")
      ),
      payments: list(payments),
      total: list(total)
    }
  }
  const order = (source?: string) =>
    Operation.manageSellOffer({ source, selling: Asset.native(), buying: token, amount: "10", price: "1" })
  const pathPayment = (source: string | undefined, destination: string) =>
    Operation.pathPaymentStrictSend({
      source,
      sendAsset: Asset.native(),
      sendAmount: "5",
      destination,
      destAsset: token,
      destMin: "0.0000001",
      path: []
    })

  test("a transaction of somebody else only fills orders", () => {
    const expected = { fills: ["3 XLM for 0.3 TOK"], payments: [], total: [] }
    expect(exact([trade(1, "3", "0.3")])).toEqual(expected)
    expect(exact([trade(1, "3", "0.3")], batch(order(), order(muxedWallet)))).toEqual(expected)
  })

  test.each([
    ["plain", wallet],
    ["muxed", muxedWallet]
  ])("an own order that is filled at once belongs to the transaction (%s source)", (_, source) => {
    expect(exact([trade(2, "3", "0.3"), trade(2, "1", "0.1")], batch(order(), order(source)))).toEqual({
      fills: [],
      payments: [],
      total: [
        ["XLM", "-4"],
        ["TOK", "0.4"]
      ]
    })
  })

  test("the trades of an own path payment are not added to its amounts", () => {
    const tx = batch(pathPayment(wallet, other))
    expect(exact([change(1, "-5"), trade(1, "5", "0.5")], tx)).toEqual({
      fills: [],
      payments: [["XLM", "-5"]],
      total: [["XLM", "-5"]]
    })
    expect(getExactAmounts(wallet, [change(1, "-5")], tx).total[0].publicKeys).toEqual([other])
  })

  test("an operation can pay the account and fill its order", () => {
    const tx = batch(pathPayment(undefined, wallet))
    expect(exact([change(1, "0.5", tokenID), trade(1, "5", "0.5")], tx)).toEqual({
      fills: ["5 XLM for 0.5 TOK"],
      payments: [["TOK", "0.5"]],
      total: [["TOK", "0.5"]]
    })
  })

  test("sums fills per pair of assets", () => {
    const back: BalanceEffect = {
      operation: 2,
      offerID: "2",
      amounts: [
        { asset: tokenID, amount: "-2" },
        { asset: "XLM", amount: "7" }
      ]
    }
    expect(exact([trade(1, "0.1", "0.01"), back, trade(3, "0.2", "0.02")]).fills).toEqual([
      "0.3 XLM for 0.03 TOK",
      "2 TOK for 7 XLM"
    ])
  })

  test("a payment to self adds up to nothing", () => {
    const tx = batch(Operation.payment({ source: wallet, destination: wallet, asset: token, amount: "0.5" }))
    expect(exact([change(1, "0.5", tokenID), change(1, "-0.5", tokenID)], tx)).toEqual({
      fills: [],
      payments: [],
      total: []
    })
  })

  test("shows what the envelope does not tell", () => {
    const merge = batch(Operation.accountMerge({ destination: wallet }))
    const claim = batch(Operation.claimClaimableBalance({ source: wallet, balanceId: "00000000" + "ab".repeat(32) }))
    expect(exact([change(1, "12.5")], merge).total).toEqual([["XLM", "12.5"]])
    expect(exact([change(1, "3", tokenID)], claim).total).toEqual([["TOK", "3"]])
  })
})
