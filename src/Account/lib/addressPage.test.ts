import {
  Account,
  Asset,
  Claimant,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  TransactionBuilder
} from "@stellar/stellar-sdk"
import { describe, expect, test, vi } from "vitest"
import type { BalanceEffect } from "~Generic/lib/cache-db"
import { DecodedTransactionResponse, HistoryRow } from "~Generic/hooks/_caches"
import { getExactAmounts } from "~Generic/lib/paymentSummary"
import { getOpenAddress, getOtherSides, getRowsWithAddress } from "./addressPage"

vi.mock("~Workers/worker-controller", () => ({ workers: new Promise(() => undefined) }))

const [me, bob, carol, dave] = Array.from({ length: 4 }, () => Keypair.random().publicKey())
const muxed = (address: string) => new MuxedAccount(new Account(address, "0"), "42").accountId()
const xlm = Asset.native()

type XdrOperation = ReturnType<typeof Operation.payment>

function build(source: string, ...operations: any[]) {
  const builder = new TransactionBuilder(new Account(source, "0"), { fee: "100", networkPassphrase: Networks.PUBLIC })
  operations.forEach((operation: XdrOperation) => builder.addOperation(operation))
  return builder.setTimeout(0).build()
}

const pay = (destination: string, amount = "1", source?: string) =>
  Operation.payment({ amount, asset: xlm, destination, source })
const swap = (destination: string, source?: string) =>
  Operation.pathPaymentStrictSend({
    destination,
    source,
    sendAsset: xlm,
    sendAmount: "5",
    destAsset: xlm,
    destMin: "1",
    path: []
  })
const receive = (destination: string) =>
  Operation.pathPaymentStrictReceive({
    destination,
    sendAsset: xlm,
    sendMax: "5",
    destAsset: xlm,
    destAmount: "1",
    path: []
  })
const offer = (...destinations: string[]) =>
  Operation.createClaimableBalance({
    amount: "1",
    asset: xlm,
    claimants: destinations.map((destination) => new Claimant(destination))
  })

describe("getOtherSides", () => {
  test.each([
    ["a payment sent", me, pay(bob), [bob]],
    ["a payment received", bob, pay(me), [bob]],
    ["a payment with a source of its own", carol, pay(me, "1", bob), [bob]],
    ["a payment to a muxed address", me, pay(muxed(bob)), [bob]],
    ["a payment from and to muxed addresses", carol, pay(muxed(me), "1", muxed(bob)), [bob]],
    ["a path payment sent", me, swap(bob), [bob]],
    ["a path payment received", bob, swap(me), [bob]],
    ["a strict receive path payment", me, receive(bob), [bob]],
    ["an account created", me, Operation.createAccount({ destination: bob, startingBalance: "1" }), [bob]],
    ["being created", bob, Operation.createAccount({ destination: me, startingBalance: "1" }), [bob]],
    ["merging into another account", me, Operation.accountMerge({ destination: bob }), [bob]],
    ["another account merged into this one", bob, Operation.accountMerge({ destination: me }), [bob]],
    ["a claimable balance created", me, offer(bob, me, carol), [bob, carol]],
    ["a claimable balance received", bob, offer(carol, me), [bob]],
    ["a claimable balance for others", bob, offer(carol), []],
    ["a payment to self", me, pay(me), []],
    ["a payment between others", bob, pay(carol), []],
    ["anything else", me, Operation.manageData({ name: "a", value: "b" }), []]
  ])("%s", (_, source, operation, expected) => {
    const transaction = build(source, operation)
    expect(getOtherSides(me, transaction.operations[0], transaction)).toEqual(expected)
  })
})

describe("getRowsWithAddress", () => {
  const change = (operation: number, amount: string): BalanceEffect => ({
    operation,
    amounts: [{ asset: "XLM", amount }]
  })
  const createRow = (decodedTx: ReturnType<typeof build>, effects: BalanceEffect[] = []) => {
    const { payments, total } = getExactAmounts(me, effects, decodedTx)
    return { decodedTx, effects, exactPaymentSummary: total, payments } as unknown as DecodedTransactionResponse
  }
  const summaries = (row: HistoryRow, address: string) =>
    (getRowsWithAddress(me, address, [row]) as DecodedTransactionResponse[]).map(({ exactPaymentSummary }) =>
      exactPaymentSummary!.map(({ balanceChange, publicKeys }) => [balanceChange.toString(), publicKeys])
    )

  test("a payment to several addresses only has the amount of the one, also if it is a path payment", () => {
    const row = createRow(build(me, pay(bob, "1"), swap(carol), pay(bob, "2"), pay(me, "9")), [
      change(1, "-1"),
      change(2, "-5"),
      change(3, "-2")
    ])
    expect(summaries(row, bob)).toEqual([[["-3", [bob]]]])
    expect(summaries(row, carol)).toEqual([[["-5", [carol]]]])
    expect(summaries(row, muxed(carol))).toEqual([[["-5", [carol]]]])
    expect(summaries(row, dave)).toEqual([])
    // The details show all of it
    expect(getRowsWithAddress(me, bob, [row])).toMatchObject([{ decodedTx: row.decodedTx, payments: row.payments }])
  })

  test("amounts that cancel out leave an empty summary", () => {
    const row = createRow(build(me, pay(bob, "2"), pay(me, "2", bob), pay(carol, "7")), [
      change(1, "-2"),
      change(2, "2"),
      change(3, "-7")
    ])
    expect(summaries(row, bob)).toEqual([[]])
  })

  test("a transaction with one other side stays as it is", () => {
    const row = createRow(build(me, pay(bob), Operation.manageData({ name: "a", value: "b" })), [change(1, "-1")])
    expect(getRowsWithAddress(me, bob, [row])[0]).toBe(row)
  })

  test("somebody else who was paid by the same transaction does not match", () => {
    const row = createRow(build(bob, pay(me), pay(carol)), [change(1, "1")])
    expect(getRowsWithAddress(me, carol, [row])).toEqual([])
    expect(getRowsWithAddress(me, bob, [row])).toEqual([row])
  })

  test("the sender counts if there is no other side", () => {
    const trust = (source: string) =>
      createRow(
        build(
          source,
          Operation.setTrustLineFlags({ trustor: me, asset: new Asset("A", bob), flags: { authorized: true } })
        )
      )
    const fromBob = trust(bob)
    expect(getRowsWithAddress(me, bob, [fromBob])).toEqual([fromBob])
    expect(getRowsWithAddress(me, carol, [fromBob])).toEqual([])
    expect(getRowsWithAddress(me, bob, [trust(me)])).toEqual([])
  })

  test("trades of open orders never match", () => {
    expect(getRowsWithAddress(me, bob, [{ fill: {} } as HistoryRow])).toEqual([])
  })
})

test.each([
  ["an account", bob, bob],
  ["a muxed address", muxed(bob), muxed(bob)],
  ["a federation address", "alice*example.org", "alice*example.org"],
  ["the open account", me, undefined],
  ["the open account as a muxed address", muxed(me), undefined],
  ["a wrong checksum", bob.slice(0, -1) + (bob.endsWith("A") ? "B" : "A"), undefined],
  ["something else", "hello", undefined],
  ["nothing", "", undefined]
])("getOpenAddress with %s", (_, address, expected) => {
  expect(getOpenAddress(me, `?${new URLSearchParams({ with: address })}`)).toBe(expected)
})
