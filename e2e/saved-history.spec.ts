import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const historyPath = `/accounts/${alice.publicKey()}/transactions`
const rows = (page: Page) => page.getByRole("button", { name: /^From .* XLM$/ })
const loadMore = (page: Page) => page.getByRole("button", { name: "Load more" })

/** 1, 2, 3 … with a path payment as every tenth. Those show half of the amount without their effects */
const payments = (count: number, first = 1) =>
  Array.from({ length: count }, (_, index) => first + index).map(amount => ({
    amount: String(amount),
    pathPayment: amount % 10 === 0
  }))

/** Hashes in the order of the database's keys, so oldest first */
const savedHashes = (page: Page) =>
  page.evaluate(async () => {
    const open = indexedDB.open("sunce-cache", 1)
    await new Promise(resolve => (open.onsuccess = resolve))
    const reading = open.result
      .transaction("transactions")
      .objectStore("transactions")
      .getAll()
    await new Promise(resolve => (reading.onsuccess = resolve))
    open.result.close()
    return reading.result.map(({ hash }: { hash: string }) => hash)
  })

async function openAlice(page: Page) {
  await page.getByRole("button", { name: "Alice" }).click()
  await expect(rows(page)).toHaveCount(15)
}

async function scrollTo(page: Page, count: number) {
  for (let shown = await rows(page).count(); shown < count; shown = await rows(page).count()) {
    await loadMore(page).click()
    await expect.poll(() => rows(page).count()).toBeGreaterThan(shown)
  }
  await expect(rows(page)).toHaveCount(count)
}

/** The newest one is the first row, and none is missing or shown twice */
async function expectAmounts(page: Page, newest: number, count: number) {
  const names = await rows(page).evaluateAll(all => all.map(row => row.getAttribute("aria-label") || row.textContent))
  const amounts = names.map(name => Number(name!.match(/([\d.]+)\s*XLM$/)![1]))
  expect(amounts).toEqual(Array.from({ length: count }, (_, index) => newest - index))
}

const historyRequests = (horizon: FakeHorizonServers, start: number) =>
  horizon.requests.slice(start).filter(({ path }) => path === historyPath)

test("saved transactions and effects are not downloaded again", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), payments(70))
  await openAlice(await startApp({ accounts }))
  const newest = horizon.mainnet.transactions[horizon.mainnet.transactions.length - 1].paging_token

  const start = horizon.requests.length
  // Opens the same account again
  const page = await startApp({ keepStorage: true })
  await expect(rows(page)).toHaveCount(15)
  await expectAmounts(page, 70, 15)
  await scrollTo(page, 45)
  await page.waitForTimeout(2000)

  // Only those that are newer than the saved ones
  expect(historyRequests(horizon, start).length).toBeGreaterThan(0)
  for (const { query } of historyRequests(horizon, start)) {
    expect([query.get("order"), query.get("cursor")]).toEqual(["asc", newest])
  }
  const effectsOf = horizon.requests.map(({ path }) => path).filter(path => /^\/transactions\/\w+\/effects$/.test(path))
  expect(new Set(effectsOf).size).toBe(effectsOf.length)
})

test("offline after a restart, everything that was loaded can be scrolled", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), payments(120))
  const online = await startApp({ accounts })
  await openAlice(online)
  await scrollTo(online, 120)
  await expect(loadMore(online)).toHaveCount(0)

  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  await expect(rows(page)).toHaveCount(15)
  await scrollTo(page, 120)
  await expectAmounts(page, 120, 120)
  await expect(loadMore(page)).toHaveCount(0)
})

for (const fails of [false, true]) {
  const name = fails ? ", also if the first server fails after one page" : ""
  test(`what happened while the app was closed is added without a hole${name}`, async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addPayments(alice.publicKey(), payments(20))
    const before = await startApp({ accounts })
    await openAlice(before)
    await expect.poll(async () => (await savedHashes(before)).length).toBe(20)
    await before.close()

    horizon.addPayments(alice.publicKey(), payments(130, 21))
    const start = horizon.requests.length
    if (fails) horizon.setLatency(1000)
    const page = await startApp({ keepStorage: true })
    if (fails) {
      await expect.poll(() => historyRequests(horizon, start).length).toBeGreaterThan(0)
      horizon.setMode("sdf", { status: 500 })
    }
    await expect
      .poll(() => savedHashes(page), { timeout: 20_000 })
      .toEqual(horizon.mainnet.transactions.map(({ hash }) => hash))
    if (fails) expect(historyRequests(horizon, start).some(({ server }) => server !== "sdf")).toBe(true)

    await expect(rows(page).first()).toHaveAccessibleName(/ 150\.00 XLM$/)
    await scrollTo(page, 150)
    await expectAmounts(page, 150, 150)
  })
}

test("a server with short history neither ends the list nor leaves a hole", async ({ horizon, startApp }) => {
  // The failed servers are asked again after 30 s
  test.setTimeout(120_000)
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  const hashes = horizon.addPayments(alice.publicKey(), payments(110))
  horizon.setElderLedger("lobstr", horizon.ledgerOf(hashes[40]))
  horizon.setMode("sdf", "down")
  horizon.setMode("stellarx", "down")

  const page = await startApp({ accounts })
  await openAlice(page)
  await scrollTo(page, 70)
  await loadMore(page).click()
  await page.waitForTimeout(1000)
  await expect(loadMore(page)).toBeEnabled()
  await expect(rows(page)).toHaveCount(70)
  expect(await savedHashes(page)).toEqual(hashes.slice(40))

  horizon.setMode("all", "up")
  await expect(async () => {
    await loadMore(page).click({ timeout: 1000 })
    expect(await rows(page).count()).toBeGreaterThan(70)
  }).toPass({ timeout: 60_000 })
  await scrollTo(page, 110)
  await expect(loadMore(page)).toHaveCount(0)
  await expectAmounts(page, 110, 110)
  expect(await savedHashes(page)).toEqual(hashes)
})

test("a path payment without effects shows an estimate, and the exact amount next time", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "8", pathPayment: true }])
  let isBlocked = true
  const page = await startApp({ accounts })
  await page.route(/\/transactions\/\w+\/effects/, route => (isBlocked ? route.abort() : route.continue()))
  await page.getByRole("button", { name: "Alice" }).click()
  await expect(rows(page)).toHaveAccessibleName(/ 4\.00 XLM$/)

  isBlocked = false
  await page.reload()
  await expect(rows(page)).toHaveAccessibleName(/ 8\.00 XLM$/)
})

test("testnet history scrolls, and is not saved", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100", testnet: true })
  horizon.addPayments(alice.publicKey(), payments(70))
  const page = await startApp({ accounts: [{ ...accounts[0], testnet: true }] })
  await openAlice(page)
  await scrollTo(page, 70)
  await expectAmounts(page, 70, 70)
  await expect(loadMore(page)).toHaveCount(0)
  expect(await savedHashes(page)).toEqual([])
})

test("history works without IndexedDB", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), payments(70))
  const page = await startApp({ accounts })
  await page.addInitScript(() => {
    const remove = 'Object.defineProperty(self, "indexedDB", { value: undefined });'
    ;(0, eval)(remove)
    // This script does not run in workers
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        const load = `import(${JSON.stringify(new URL(String(url), location.href).href)})`
        super(URL.createObjectURL(new Blob([remove, load], { type: "text/javascript" })), options)
      }
    }
  })
  await page.reload()
  await openAlice(page)
  expect(page.workers()).toHaveLength(1)
  expect(await page.workers()[0].evaluate(() => typeof indexedDB)).toBe("undefined")
  await scrollTo(page, 70)
  await expectAmounts(page, 70, 70)
  await expect(loadMore(page)).toHaveCount(0)
  horizon.addPayments(alice.publicKey(), [{ amount: "71" }])
  await expect(rows(page).first()).toHaveAccessibleName(/ 71\.00 XLM$/)
})
