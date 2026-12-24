import { Asset, Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "vitest"
import { isCodeAmbiguous } from "./stellar"

const [issuerA, issuerB] = [Keypair.random().publicKey(), Keypair.random().publicKey()]
const native = { asset_type: "native" }
const pool = { asset_type: "liquidity_pool_shares" }
const line = (code: string, issuer: string) => ({
  asset_type: "credit_alphanum4",
  asset_code: code,
  asset_issuer: issuer
})

test.each([
  ["only the asset itself", [line("USDC", issuerA), native, pool], false],
  ["another code of the same issuer", [line("EURC", issuerA)], false],
  ["the same code of another issuer", [line("USDC", issuerA), line("USDC", issuerB)], true]
])("a code is ambiguous: %s", (_, balances, expected) => {
  expect(isCodeAmbiguous(new Asset("USDC", issuerA), balances as any)).toBe(expected)
})

test("a token called XLM is not mistaken for the native asset", () => {
  expect(isCodeAmbiguous(new Asset("XLM", issuerA), [native] as any)).toBe(true)
})
