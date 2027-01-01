import { Page } from "@playwright/test"
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk"
import { expect, historyRows, scrollHistory, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

// The criteria R1 to R10 of doc/trades-in-history.md, and G1 to G11 of doc/group-trades-in-history.md

const alice = Keypair.random()
const id = alice.publicKey()
const accounts = [{ keypair: alice, name: "Alice" }]
const effectsPath = new RegExp(`/accounts/${id}/effects\\?.*limit=200`)

/** Single trades and groups, but not the trades in an expanded group */
const orderRows = (page: Page) => page.locator("li, [role=button]").filter({ hasText: "Order trade" })
const groupRow = (page: Page) => page.getByRole("button", { name: /^Order trade/ })
const offersOf = (horizon: FakeHorizonServers) => horizon.mainnet.latest.accounts.get(id)!.offers
const openAlice = (page: Page) => page.getByRole("button", { name: "Alice" }).click()

/** The amounts of each row, from top to bottom. Orders are marked */
const rows = (page: Page) =>
  page.locator("li, [role=button]").evaluateAll(all =>
    all
      .map(row => row.textContent!)
      .filter(text => /^(From|To\b|Order trade)/.test(text))
      .map(text => {
        const amounts = text.match(/-?\s*[\d.]+\s*(XLM|TEST)/g) || []
        const texts = amounts.map(it => `${parseFloat(it.replace(/\s/g, ""))} ${it.match(/[A-Z]+/)![0]}`)
        return (text.startsWith("Order trade") ? "order " : "") + texts.join(", ")
      })
  )

/** The trades in expanded groups, from top to bottom: the time, the price and the amounts */
const expandedFills = (page: Page) =>
  page.getByRole("listitem").evaluateAll(all =>
    all
      .map(row => row.textContent!.match(/^(\d+:\d\d\s[AP]M)(1 [A-Z]+ = [\d.]+ [A-Z]+)-\s([\d.]+)XLM([\d.]+)TEST$/))
      .filter(match => match)
      .map(match => match!.slice(1).map(text => text.replace(/\s/g, " ")))
  )

const expandedAmounts = async (page: Page) =>
  (await expandedFills(page)).map(([, , sold, bought]) => `${parseFloat(sold)} for ${parseFloat(bought)}`)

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

  fill(horizon, "0.6")
  await expect.poll(() => rows(page), { timeout: 5000 }).toEqual(["order -1 XLM, 1 TEST", "7 XLM"])
  await groupRow(page).click()
  expect(await expandedAmounts(page)).toEqual(["0.6 for 0.6", "0.4 for 0.4"])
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
  await expect.poll(() => rows(page)).toEqual(["3 XLM", "order -1 XLM, 1.5 TEST"])
  await groupRow(page).click()
  // The second one is 0.4 for 0.4, and 0.5 for 1
  expect(await expandedAmounts(page)).toEqual(["0.1 for 0.1", "0.9 for 1.4"])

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
  const row = page.getByRole("button", { name: /^Place order: Sell 3.00 TEST.* - 0.5000 TEST 0.5000 XLM$/ })
  await expect(row).toBeVisible()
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
  // The app could open its database again between the two steps below, so this page must not run it
  await old.goto(new URL("manifest.webmanifest", old.url()).href)
  const saved = horizon.mainnet.transactions
    .filter(tx => tx.participants.includes(id))
    .map(tx => ({ hash: tx.hash, pagingToken: tx.paging_token, envelopeXdr: tx.envelope_xdr, createdAt: tx.created_at }))
  const version = await old.evaluate(
    async ([accountID, transactions]) => {
      const finish = (request: IDBRequest) =>
        new Promise((resolve, reject) =>
          Object.assign(request, { onsuccess: resolve, onerror: () => reject(request.error) })
        )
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

test("G6, G8: a group can be expanded, and stays so when something arrives", async ({ horizon, startApp }) => {
  fill(horizon, "0.1")
  fill(horizon, "0.2")
  const page = await startApp({ accounts })
  await openAlice(page)
  const group = groupRow(page)
  await expect(group).toContainText("2 trades")
  await expect(group).toHaveAttribute("aria-expanded", "false")

  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "true")
  expect(await expandedAmounts(page)).toEqual(["0.2 for 0.2", "0.1 for 0.1"])
  await page.keyboard.press("Enter")
  await expect(group).toHaveAttribute("aria-expanded", "false")
  expect(await expandedAmounts(page)).toEqual([])
  await page.keyboard.press("Enter")
  await expect(group).toHaveAttribute("aria-expanded", "true")

  await expect.poll(() => horizon.openStreams()).toContain(`/accounts/${id}/effects`)
  fill(horizon, "0.3")
  await expect(group).toContainText("3 trades")
  await expect(group).toBeFocused()
  expect(await rows(page)).toEqual(["order -0.6 XLM, 0.6 TEST"])
  expect(await expandedAmounts(page)).toEqual(["0.3 for 0.3", "0.2 for 0.2", "0.1 for 0.1"])

  horizon.addPayments(id, [{ amount: "5" }])
  await expect.poll(() => rows(page)).toEqual(["5 XLM", "order -0.6 XLM, 0.6 TEST"])
  await expect(group).toHaveAttribute("aria-expanded", "true")

  // These belong to a run of their own
  fill(horizon, "0.05")
  fill(horizon, "0.05")
  await expect.poll(() => rows(page)).toEqual(["order -0.1 XLM, 0.1 TEST", "5 XLM", "order -0.6 XLM, 0.6 TEST"])
  await expect(group.first()).toHaveAttribute("aria-expanded", "false")
  expect(await expandedAmounts(page)).toEqual(["0.3 for 0.3", "0.2 for 0.2", "0.1 for 0.1"])
})

test("G1, G6: a group of an earlier day is below its date, and its trades show their time and price", async ({
  horizon,
  startApp
}) => {
  const second = offersOf(horizon)[1].id
  horizon.addTransaction({ fills: [{ owner: id, offerID: second, amount: "0.2" }] })
  horizon.addTransaction({ fills: [{ owner: id, offerID: second, amount: "0.3" }] })
  const page = await startApp({ accounts })
  const [newer, older] = horizon.mainnet.transactions.slice(-2).reverse()
  const format = (options: Intl.DateTimeFormatOptions) =>
    [newer, older].map(({ created_at }) => new Date(created_at).toLocaleString("en-US", options).replace(/\s/g, " "))

  await page.clock.setFixedTime(Date.now() + 2 * 24 * 60 * 60 * 1000)
  await openAlice(page)
  const isOtherYear = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).getFullYear() !== new Date().getFullYear()
  const [date] = format({ day: "numeric", month: "long", year: isOtherYear ? "numeric" : undefined })
  const [newerTime, olderTime] = format({ hour: "numeric", minute: "2-digit" })
  await expect(groupRow(page)).toContainText("2 trades")
  await expect(groupRow(page)).toContainText(newerTime.replace(" ", "\u202f"))
  await expect(page.getByRole("listitem").filter({ hasText: date })).toHaveText(date)

  await groupRow(page).click()
  // Each XLM was sold for 2 TEST
  expect(await expandedFills(page)).toEqual([
    [newerTime, "1 TEST = 0.5 XLM", "0.3000", "0.6000"],
    [olderTime, "1 TEST = 0.5 XLM", "0.2000", "0.4000"]
  ])
})

test("G9: older history loads although it only adds to a group", async ({ horizon, startApp }) => {
  horizon.addPayments(id, [{ amount: "7" }])
  for (let count = 0; count < 40; count++) fill(horizon, "0.01")
  const page = await startApp({ accounts })
  await openAlice(page)
  await expect.poll(() => rows(page)).toEqual(["order -0.4 XLM, 0.4 TEST", "7 XLM"])
  await expect(groupRow(page)).toContainText("40 trades")
})

test("G10, G11: loading stops by itself, and goes on with the button", async ({ horizon, startApp }) => {
  horizon.addPayments(id, [{ amount: "7" }])
  for (let count = 0; count < 400; count++) fill(horizon, "0.001")
  const page = await startApp({ accounts })
  await openAlice(page)
  // The first 15, and 20 loads of up to 15
  const loaded = async () => Number((await groupRow(page).textContent())!.match(/(\d+)\+ trades/)![1])
  await expect.poll(loaded, { timeout: 30_000 }).toBeGreaterThan(250)
  await page.waitForTimeout(3000)
  expect(await loaded()).toBeLessThanOrEqual(315)

  await page.getByRole("button", { name: "Load more" }).click()
  await expect(historyRows(page)).toHaveCount(1, { timeout: 30_000 })
  await expect(groupRow(page)).toContainText("400 trades")
})
