import { Account, Networks, Operation, StrKey, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"
import { PayStellarUri, parseStellarUri } from "@suncewallet/stellar-uri"
import { describe, expect, test } from "vitest"
import { createPaymentMemo, getPaymentMemoType, getPaymentRequestAsset } from "./payment-request"

const address = (byte: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte))
const source = address(1)
const destination = address(2)
const issuer = address(3)
const hash = Buffer.from(Array.from({ length: 32 }, (_, index) => 255 - index))
const credit = { asset_code: "QTOK", asset_issuer: issuer }

const request = (params: Record<string, string>) =>
  parseStellarUri(
    "web+stellar:pay?" + new URLSearchParams({ destination, amount: "1", ...params })
  ) as PayStellarUri

describe("payment request to transaction", () => {
  test.each<[string, Record<string, string>, string, string | Buffer | null]>([
    ["XLM without memo", {}, "none", null],
    ["XLM with untyped memo", { memo: "Coffee" }, "text", "Coffee"],
    ["XLM with max ID memo", { memo_type: "MEMO_ID", memo: "18446744073709551615" }, "id", "18446744073709551615"],
    ["credit with text memo", { ...credit, memo_type: "text", memo: "invoice" }, "text", "invoice"],
    ["credit with hash memo", { ...credit, memo_type: "MEMO_HASH", memo: hash.toString("base64") }, "hash", hash],
    ["credit with return memo", { ...credit, memo_type: "MEMO_RETURN", memo: hash.toString("base64") }, "return", hash]
  ])("%s", (_, params, expectedType, expectedValue) => {
    const uri = request(params)
    const asset = getPaymentRequestAsset(uri)!
    const memo = createPaymentMemo(getPaymentMemoType(uri.memoType, uri.memo || ""), uri.memo || "")
    const tx = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: uri.destination, amount: uri.amount!, asset }))
      .addMemo(memo)
      .setTimeout(0)
      .build()

    const decoded = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET) as Transaction
    expect(decoded.signatures).toHaveLength(0)
    const payment = decoded.operations[0] as Operation.Payment
    expect(payment.destination).toBe(destination)
    expect(payment.asset.code).toBe(params.asset_code || "XLM")
    expect(payment.asset.issuer).toBe(params.asset_issuer)
    expect(decoded.memo.type).toBe(expectedType)

    const value = decoded.memo.value
    if (Buffer.isBuffer(expectedValue)) {
      expect(Buffer.from(value as Buffer).toString("hex")).toBe(expectedValue.toString("hex"))
    } else {
      expect(value === null ? null : value!.toString()).toBe(expectedValue)
    }
  })
})

test("treats a lower-case xlm code as the native asset", () => {
  expect(getPaymentRequestAsset(request({ asset_code: "xlm" }))!.isNative()).toBe(true)
})

test.each<[string, Record<string, string>]>([
  ["invalid issuer", { asset_code: "USD", asset_issuer: "invalid" }],
  ["missing issuer", { asset_code: "USD" }],
  ["missing code", { asset_issuer: issuer }]
])("rejects an asset with %s", (_, params) => {
  expect(getPaymentRequestAsset(request(params))).toBeUndefined()
})

test.each([
  ["id", "18446744073709551616"],
  ["hash", "too-short"],
  ["return", ""],
  ["unsupported", "value"]
])("rejects an invalid %s memo", (type, value) => {
  expect(() => createPaymentMemo(type as any, value)).toThrow()
})

test.each([
  ["MEMO_HASH", "hash"],
  ["hash", "hash"]
])("accepts %s as a memo type", (type, expected) => {
  expect(getPaymentMemoType(type, "value")).toBe(expected)
})
