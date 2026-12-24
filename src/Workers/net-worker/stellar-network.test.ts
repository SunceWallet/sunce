import { afterEach, beforeAll, expect, test, vi } from "vitest"
import { configureHorizon, fetchLatestAccountEffect } from "./stellar-network"

const respondWith = (body: unknown, status: number = 200) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }))
  )

beforeAll(() => configureHorizon({ mainnet: [], testnet: ["https://horizon-testnet.stellar.org"] }))
afterEach(() => vi.unstubAllGlobals())

test("fetchLatestAccountEffect returns the first record of the page", async () => {
  respondWith({ _embedded: { records: [{ paging_token: "200-1" }] } })
  expect(await fetchLatestAccountEffect(true, "GABC")).toEqual({ paging_token: "200-1" })
})

test("fetchLatestAccountEffect returns null for an empty page", async () => {
  respondWith({ _embedded: { records: [] } })
  expect(await fetchLatestAccountEffect(true, "GABC")).toBe(null)
})

test("fetchLatestAccountEffect returns null for an unknown account", async () => {
  respondWith({ status: 404 }, 404)
  expect(await fetchLatestAccountEffect(true, "GABC")).toBe(null)
})
