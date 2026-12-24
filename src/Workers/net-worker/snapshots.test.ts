import { Asset, Keypair, Operation, TransactionBuilder, Account, Networks } from "@stellar/stellar-sdk"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { accountDataUpdates, handleSubmittedTransaction } from "./optimistic-updates/index"
import { configureHorizon, fetchAccountData, fetchAccountOpenOrders, setWalletAccounts } from "./stellar-network"

const saveSnapshot = vi.hoisted(() => vi.fn())
vi.mock("~Generic/lib/cache-db", () => ({ saveSnapshot }))

const wallet = Keypair.random().publicKey()
const issuer = Keypair.random().publicKey()

let ledgers: (number | undefined)[] // of the replies with orders. The last one is for all others
let offerCount: number
let offerRequests: URLSearchParams[]
let release: (() => void) | undefined // if set, account requests wait

const reply = (body: unknown, ledger?: number, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...(ledger ? { "Latest-Ledger": String(ledger) } : {}) }
  })

beforeEach(() => {
  saveSnapshot.mockReset()
  accountDataUpdates.updates.clear()
  ledgers = [7]
  offerCount = 0
  offerRequests = []
  release = undefined

  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname, searchParams } = new URL(input)
    const ledger = ledgers.length > 1 && pathname.endsWith("/offers") ? ledgers.shift() : ledgers[ledgers.length - 1]

    if (pathname === "/") return reply({ history_elder_ledger: 1, history_latest_ledger: 7 })
    if (pathname === "/assets") {
      return reply({ _embedded: { records: [{ asset_code: "OWN", asset_issuer: wallet, flags: {} }] } }, ledger)
    }
    if (pathname.endsWith("/offers")) {
      offerRequests.push(searchParams)
      const last = Number(searchParams.get("cursor") || offerCount + 1)
      const length = Math.min(Number(searchParams.get("limit")), last - 1)
      const records = Array.from({ length }, (_, index) => ({ paging_token: String(last - 1 - index) }))
      return reply({ _embedded: { records } }, ledger)
    }
    if (release) await new Promise<void>(resolve => (release = resolve))
    const accountID = pathname.split("/")[2]
    return reply({ account_id: accountID, balances: [{ asset_type: "native" }], sequence: "1" }, ledger)
  })
  configureHorizon({ mainnet: ["https://main.example"], testnet: ["https://test.example"] })
  setWalletAccounts([wallet])
})

afterEach(() => vi.unstubAllGlobals())

test("saves the account with its issued assets, but without predicted updates", async () => {
  const transaction = new TransactionBuilder(new Account(wallet, "1"), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(Operation.changeTrust({ asset: new Asset("NEW", issuer) }))
    .setTimeout(0)
    .build()
  handleSubmittedTransaction(false, transaction)

  const codes = (account: any) => account.balances.map((balance: any) => balance.asset_code)
  expect(codes(await fetchAccountData(false, wallet))).toEqual([undefined, "OWN", "NEW"])
  expect(saveSnapshot).toHaveBeenCalledTimes(1)

  const [snapshot] = saveSnapshot.mock.calls[0]
  expect(snapshot).toMatchObject({ type: "account", accountID: wallet, ledger: 7, fetchedAt: expect.any(Number) })
  expect(codes(snapshot.value)).toEqual([undefined, "OWN"])
})

test.each<[string, () => Promise<unknown>]>([
  ["testnet", () => Promise.all([fetchAccountData(true, wallet), fetchAccountOpenOrders(true, wallet)])],
  ["others", () => Promise.all([fetchAccountData(false, issuer), fetchAccountOpenOrders(false, issuer)])],
  ["an account without its issued assets", () => fetchAccountData(false, wallet, undefined, true)],
  [
    "a reply without a ledger",
    () => {
      ledgers = [undefined]
      return Promise.all([fetchAccountData(false, wallet), fetchAccountOpenOrders(false, wallet)])
    }
  ]
])("does not save %s", async (_, load) => {
  await load()
  expect(saveSnapshot).not.toHaveBeenCalled()
})

test("does not save a late reply for an account that was removed", async () => {
  release = () => undefined
  const waiting = release
  const loading = fetchAccountData(false, wallet)
  await vi.waitFor(() => expect(release).not.toBe(waiting))
  setWalletAccounts([])
  release()
  expect(await loading).toMatchObject({ account_id: wallet })
  expect(saveSnapshot).not.toHaveBeenCalled()
})

test("fetches all pages of open orders, and saves them as one list with the oldest ledger", async () => {
  offerCount = 450
  ledgers = [9, 8, 9]
  const offers = await fetchAccountOpenOrders(false, wallet)
  expect(offers.map(offer => offer.paging_token)).toEqual(Array.from({ length: 450 }, (_, index) => `${450 - index}`))
  expect(offerRequests.map(query => query.get("cursor"))).toEqual([null, "251", "51"])
  expect(saveSnapshot).toHaveBeenCalledTimes(1)
  expect(saveSnapshot).toHaveBeenCalledWith(expect.objectContaining({ type: "offers", ledger: 8, value: offers }))
})

test("does not save orders if one of the pages has no ledger", async () => {
  offerCount = 250
  ledgers = [9, undefined, 9]
  expect(await fetchAccountOpenOrders(false, wallet)).toHaveLength(250)
  expect(saveSnapshot).not.toHaveBeenCalled()
})
