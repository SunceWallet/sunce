import { Horizon } from "@stellar/stellar-sdk"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { horizonClient } from "../lib/horizon-client"
import { fetchWebAuthData } from "./sep-10"

const resolveToml = vi.hoisted(() => vi.fn())
vi.mock("@suncewallet/stellar-sep-10", () => ({
  fetchWebAuthData: async (horizon: Horizon.Server, issuerAccountID: string) =>
    resolveToml((await horizon.loadAccount(issuerAccountID)).home_domain)
}))

const servers = ["https://one.test", "https://two.test"]
const asked: string[] = []
let failing: string[] = []

beforeEach(() => {
  asked.length = 0
  horizonClient.configure({ mainnet: servers, testnet: [] })
  servers.forEach(server => horizonClient.reportResult(server, true))
  resolveToml.mockReset().mockImplementation(async domain => ({ domain }))
  vi.spyOn(Horizon.Server.prototype, "loadAccount").mockImplementation(async function(this: Horizon.Server) {
    const { origin } = new URL(String(this.serverURL))
    asked.push(origin)
    if (failing.includes(origin)) throw Error("Network Error")
    return { home_domain: "issuer.test" } as any
  })
})
afterEach(() => {
  failing = []
  vi.restoreAllMocks()
})

test("asks the next server when the first fails", async () => {
  failing = [servers[0]]
  expect(await fetchWebAuthData(false, "GA")).toEqual({ domain: "issuer.test" })
  expect(asked).toEqual(servers)
})

test("a failure of the issuer's own server does not count as one of Horizon", async () => {
  resolveToml.mockRejectedValue(Error("Failed to fetch"))
  await expect(fetchWebAuthData(false, "GA")).rejects.toThrow("Failed to fetch")
  expect(asked).toEqual([servers[0]])
  expect(await horizonClient.pickServer(false)).toBe(servers[0])
})
