import { Account, Asset, Keypair, MuxedAccount, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { describe, expect, test } from "vitest"
import { getPaymentSummary } from "./paymentSummary"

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
