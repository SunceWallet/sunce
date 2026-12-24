import { Page } from "@playwright/test"
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk"
import { expect, historyRows, scrollHistory, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

// The criteria R1 to R10 of doc/trades-in-history.md

const alice = Keypair.random()
const id = alice.publicKey()
const accounts = [{ keypair: alice, name: "Alice" }]
const effectsPath = new RegExp(`/accounts/${id}/effects\\?.*limit=200`)

const orderRows = (page: Page) => page.getByRole("listitem").filter({ hasText: "Your order: sold" })
const offersOf = (horizon: FakeHorizonServers) => horizon.mainnet.latest.accounts.get(id)!.offers
const openAlice = (page: Page) => page.getByRole("button", { name: "Alice" }).click()

/** The amounts of each row, from top to bottom. Orders are marked */
const rows = (page: Page) =>
  page.locator("li, [role=button]").evaluateAll(all =>
    all
      .map(row => row.textContent!)
      .filter(text => /^(From|To|Your order)/.test(text))
      .map(text => {
        const amounts = text.match(/-?\s*[\d.]+\s*(XLM|TEST)/g) || []
        const texts = amounts.map(it => `${parseFloat(it.replace(/\s/g, ""))} ${it.match(/[A-Z]+/)![0]}`)
        return (text.startsWith("Your order") ? "order " : "") + texts.join(", ")
      })
  )

/** Fills the first order in part. It sells 1 XLM for 1 TEST */
function fill(horizon: FakeHorizonServers, amount: string) {
  return horizon.addTransaction({ fills: [{ owner: id, offerID: offersOf(horizon)[0].id, amount }] })
}

/** Payments of 1, 2, 3 … XLM, and after each fifth one a trade. Returns their rows, newest first */
function addHistory(horizon: FakeHorizonServers, count: number, first = 1) {
  const expected: string[] = []
  for (let amount = first; amount < first + count; amount++) {
    horizon.addPayments(id, [{ amount: String(amount) }])
    expected.unshift(`${amount} XLM`)
    if (amount % 5 === 0) {
      fill(horizon, "0.01")
      expected.unshift("order -0.01 XLM, 0.01 TEST")
    }
  }
  return expected
}

/** Scrolls until everything is there. There are 4 rows of payments in 5 */
async function expectRows(page: Page, expected: string[]) {
  await scrollHistory(page, expected.filter(row => !row.startsWith("order")).length)
  await expect.poll(() => rows(page)).toEqual(expected)
}

function savedCount(page: Page) {
  return page.evaluate(async () => {
    const open = indexedDB.open("sunce-cache")
    await new Promise(resolve => (open.onsuccess = resolve))
    const request = open.result
      .transaction("transactions")
      .objectStore("transactions")
      .count()
    await new Promise(resolve => (request.onsuccess = resolve))
    open.result.close()
    return request.result
  })
}

test.beforeEach(({ horizon }) => horizon.addAccount({ id, balance: "100", offers: 2 }))

test("R1, R2: an order that is filled shows within 5 s", async ({ horizon, startApp }) => {
  horizon.addPayments(id, [{ amount: "7" }])
  const page = await startApp({ accounts })
  await openAlice(page)
  await expect(historyRows(page)).toHaveCount(1)
  // The stream has to be open
  await expect.poll(() => horizon.openStreams()).toContain(`/accounts/${id}/effects`)

  fill(horizon, "0.4")
  await expect(orderRows(page)).toHaveCount(1, { timeout: 5000 })
  expect(await rows(page)).toEqual(["order -0.4 XLM, 0.4 TEST", "7 XLM"])
  await expect(orderRows(page)).toContainText("Your order: sold XLM for TEST")

  fill(horizon, "0.6")
  await expect(orderRows(page)).toHaveCount(2, { timeout: 5000 })
  expect((await rows(page))[0]).toBe("order -0.6 XLM, 0.6 TEST")
})

for (const fails of [false, true]) {
  const name = fails ? ", also if the first server fails after one page" : ""
  test(`R3: orders filled while the app was closed are at their place${name}`, async ({ horizon, startApp }) => {
    const before = addHistory(horizon, 12)
    const first = await startApp({ accounts })
    await openAlice(first)
    await expect.poll(() => rows(first)).toEqual(before)
    await first.close()

    const expected = [...addHistory(horizon, 100, 13), ...before]
    const start = horizon.requests.length
    const requests = () => horizon.requests.slice(start).filter(({ path }) => path === `/accounts/${id}/transactions`)
    if (fails) horizon.setLatency(1000)
    const page = await startApp({ keepStorage: true })
    if (fails) {
      await expect.poll(() => requests().length, { timeout: 20_000 }).toBeGreaterThan(0)
      horizon.setMode("sdf", { status: 500 })
    }
    await expect.poll(() => savedCount(page), { timeout: 30_000 }).toBe(expected.length)
    if (fails) expect(new Set(requests().map(({ server }) => server)).size).toBeGreaterThan(1)
    await expectRows(page, expected)
  })
}

test("R4: orders that were loaded once can be scrolled offline", async ({ horizon, startApp }) => {
  // The 15th, 30th and 45th row is a trade, and those are the last ones of a load
  const expected = addHistory(horizon, 52)
  const online = await startApp({ accounts })
  await openAlice(online)
  await expectRows(online, expected)

  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  await expect(historyRows(page).first()).toBeVisible()
  await expectRows(page, expected)
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0)
})

test("R5, R6: one transaction can fill two orders, or pay the account as well", async ({ horizon, startApp }) => {
  const [first, second] = offersOf(horizon)
  horizon.addTransaction({
    fills: [
      { owner: id, offerID: first.id, amount: "0.4" },
      { owner: id, offerID: second.id, amount: "0.5" }
    ]
  })
  horizon.addTransaction({
    operations: [Operation.payment({ destination: id, asset: Asset.native(), amount: "3" })],
    fills: [{ owner: id, offerID: first.id, amount: "0.1" }]
  })
  const page = await startApp({ accounts })
  await openAlice(page)
  // 0.4 for 0.4, and 0.5 for 1
  const expected = ["3 XLM", "order -0.1 XLM, 0.1 TEST", "order -0.9 XLM, 1.4 TEST"]
  await expect.poll(() => rows(page)).toEqual(expected)

  await historyRows(page).click()
  await expect(page.getByRole("dialog")).toContainText("3.0000000")
})

test("R7: an own order that is filled at once shows what was traded", async ({ horizon, startApp }) => {
  const bob = Keypair.random().publicKey()
  horizon.addAccount({ id: bob, balance: "100", offers: 1 })
  const [offer] = horizon.mainnet.latest.accounts.get(bob)!.offers
  const [code, issuer] = offer.buying.split(":")
  const token = new Asset(code, issuer)
  horizon.addTransaction({ operations: [Operation.payment({ destination: id, asset: token, amount: "10" })] })
  horizon.addTransaction({
    from: id,
    operations: [Operation.manageSellOffer({ selling: token, buying: Asset.native(), amount: "3", price: "1" })],
    fills: [{ owner: bob, offerID: offer.id, amount: "0.5" }]
  })
  const page = await startApp({ accounts })
  await openAlice(page)
  await expect(page.getByRole("button", { name: /^Order: Sell 3.00 TEST.* - 0.5000 TEST 0.5000 XLM$/ })).toBeVisible()
  await expect(orderRows(page)).toHaveCount(0)
})

test("R8: a merged account shows what it had", async ({ horizon, startApp }) => {
  const bob = Keypair.random().publicKey()
  horizon.addAccount({ id: bob, balance: "50" })
  horizon.addTransaction({ from: bob, operations: [Operation.accountMerge({ destination: id })] })
  const page = await startApp({ accounts })
  await openAlice(page)
  // Without the fee
  await expect(page.getByRole("button", { name: /^Merge Account .* 49.9999 XLM$/ })).toBeVisible()
})

test("R9: without effects nothing is saved, and nothing is missing later", async ({ horizon, startApp }) => {
  const before = addHistory(horizon, 7)
  const first = await startApp({ accounts })
  await openAlice(first)
  await expect.poll(() => rows(first)).toEqual(before)
  await first.close()

  const expected = [...addHistory(horizon, 30, 8), ...before]
  // Nothing can be loaded before the effects are blocked
  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  let blocked = 0
  let isBlocked = true
  await page.route(effectsPath, route => {
    if (!isBlocked) return route.continue()
    blocked++
    return route.fulfill({ status: 500, body: "{}" })
  })
  horizon.setMode("all", "up")
  await page.reload()
  await expect.poll(() => blocked, { timeout: 20_000 }).toBeGreaterThan(0)
  await page.waitForTimeout(3000)
  expect(await rows(page)).toEqual(before)
  expect(await savedCount(page)).toBe(before.length)

  isBlocked = false
  await page.reload()
  await expectRows(page, expected)
})

test("R10: older trades appear after an update from version 1", async ({ horizon, startApp }) => {
  const expected = addHistory(horizon, 23)
  const old = await startApp({ accounts })
  await openAlice(old)
  await expect(historyRows(old).first()).toBeVisible()
  horizon.setMode("all", "down")
  const saved = horizon.mainnet.transactions
    .filter(tx => tx.participants.includes(id))
    .map(tx => ({ hash: tx.hash, pagingToken: tx.paging_token, envelopeXdr: tx.envelope_xdr, createdAt: tx.created_at }))
  const version = await old.evaluate(
    async ([accountID, transactions]) => {
      const finish = (request: IDBRequest) =>
        new Promise((resolve, reject) => Object.assign(request, { onsuccess: resolve, onerror: reject }))
      // The app closes its connection for this
      await finish(indexedDB.deleteDatabase("sunce-cache"))
      const open = indexedDB.open("sunce-cache", 1)
      open.onupgradeneeded = () => {
        const snapshots = open.result.createObjectStore("snapshots")
        snapshots.put({ type: "historyEnd", accountID }, ["historyEnd", accountID])
        const store = open.result.createObjectStore("transactions")
        for (const tx of transactions) store.put(tx, [accountID, tx.pagingToken.padStart(20, "0")])
      }
      await finish(open)
      open.result.close()
      return (await indexedDB.databases()).find(({ name }) => name === "sunce-cache")!.version
    },
    [id, saved] as const
  )
  expect(version).toBe(1)
  await old.close()

  horizon.setMode("all", "up")
  const page = await startApp({ keepStorage: true })
  await expectRows(page, expected)
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0)
})
