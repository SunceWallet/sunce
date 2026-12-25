import { _electron, ElectronApplication, Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import {
  createKeys,
  defaultSettings,
  expect,
  extractOldBuild,
  fakeNetworkArgs,
  historyRows,
  scrollHistory,
  snapshots,
  test
} from "./app"
import { FakeHorizonServers, ServerMode } from "./fake-horizon"

// One test per criterion in section 2 of doc/offline-first-data-layer.md. A8 is in cached-start.spec.ts,
// and A12 in open-account.perf.spec.ts

const [alice, bob] = [Keypair.random(), Keypair.random()]
const carol = Keypair.random().publicKey()
const accounts = [
  { keypair: alice, name: "Alice" },
  { keypair: bob, name: "Bob" }
]
const unconfirmed = "The account data is not up to date. This is possible again once it has been updated."
const historyPath = `/accounts/${alice.publicKey()}/transactions`

/** The paths of the app are in the hash, so this does not reload it */
const goTo = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const card = (page: Page, name = "Alice") => page.getByRole("button", { name })
const line = (page: Page) => page.locator("[data-status-line]")
const notice = (page: Page) => page.locator("[role=status]:not([data-status-line])")
const checking = (page: Page) => page.getByRole("dialog").getByText("Checking whether it went through")
const applied = (horizon: FakeHorizonServers) => horizon.submitted.filter(submission => submission.applied)
const payments = (count: number, first = 1) =>
  Array.from({ length: count }, (_, index) => ({ amount: String(first + index), pathPayment: index % 10 === 9 }))

/** Alice has 60 payments, an open order, and 1930 XLM */
test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  horizon.addAccount({ id: bob.publicKey(), balance: "100" })
  horizon.addAccount({ id: carol, balance: "10" })
  horizon.addPayments(alice.publicKey(), payments(60))
})

const amountsOf = (page: Page) =>
  historyRows(page).evaluateAll(all =>
    all.map(row => Number((row.getAttribute("aria-label") || row.textContent)!.match(/([\d.]+)\s*XLM$/)![1]))
  )
const countDown = (from: number, to = 1) => Array.from({ length: from - to + 1 }, (_, index) => from - index)

/** Looks at everything the account has, and ends on the list of accounts */
async function visitAlice(page: Page, { balance = "1,930", newest = 60 } = {}) {
  await goTo(page, "/")
  await expect(card(page)).toContainText(balance)
  await goTo(page, "/account/1")
  await expect(page.getByText(new RegExp(`^${balance}`)).first()).toBeVisible()
  await expect(historyRows(page).first()).toHaveAccessibleName(new RegExp(` ${newest}\\.00 XLM$`))
  await scrollHistory(page, newest)
  expect(await amountsOf(page)).toEqual(countDown(newest))
  await expect(page.getByText("Open orders (1)")).toBeVisible()
  await goTo(page, "/account/1/trade/orders")
  await expect(button(page, "Cancel order")).toBeVisible()
  await goTo(page, "/account/1")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await goTo(page, "/")
  await expect(card(page)).toContainText(balance)
}

/** Like a first use of the app, which leaves its data on the device */
async function useOnce(page: Page) {
  await visitAlice(page)
  await expect.poll(async () => (await snapshots(page)).length).toBeGreaterThanOrEqual(3)
}

async function expectSavedData(page: Page) {
  await visitAlice(page)
  await expect(line(page)).toHaveText(/^Not updated since \d+:\d\d/, { timeout: 20_000 })
  await expect(page.getByRole("progressbar")).toHaveCount(0)
  await goTo(page, "/account/1")
  await expect(line(page)).toHaveText(/^Not updated since \d+:\d\d/, { timeout: 20_000 })
  await expect(page.getByRole("progressbar")).toHaveCount(0)
}

async function fillPayment(page: Page, { account = "1", amount = "5" } = {}) {
  await goTo(page, `/account/${account}/send/XLM`)
  await page.locator("input[name=destination]").fill(carol)
  await page.locator("input[name=amount]").fill(amount)
  await button(page, "Send now").click()
}

async function recordAlerts(page: Page) {
  await page.evaluate(() => {
    const alerts: string[] = []
    Object.assign(window, { alerts })
    new MutationObserver(() => {
      document.querySelectorAll("[role=alert]").forEach(alert => alerts.push(alert.textContent!))
    }).observe(document.body, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as any).alerts as string[])
}

test("A1: started without network, balances, orders and history show with their age", async ({ horizon, startApp }) => {
  await useOnce(await startApp({ accounts }))
  horizon.setMode("all", "down")
  await expectSavedData(await startApp({ keepStorage: true }))
})

test("A1 in Electron: the same from file://", async ({ horizon, services }, testInfo) => {
  const installed = existsSync(join(__dirname, "../node_modules/electron/path.txt"))
  test.skip(!installed, "Needs `node node_modules/electron/install.js`")

  // Not electron/src, as that uses the real wallet of this computer. Without its preload script the app stores keys
  // like in a browser
  let app: ElectronApplication | undefined
  const start = async () => {
    await app?.close()
    app = await _electron.launch({
      args: [...fakeNetworkArgs(horizon, services), join(__dirname, "fixtures/storage-check/electron.cjs")],
      env: {
        ...process.env,
        STORAGE_CHECK_PAGE: join(__dirname, "../dist/index.html"),
        STORAGE_CHECK_PROFILE: testInfo.outputPath("profile")
      } as Record<string, string>
    })
    const page = await app.firstWindow()
    expect(page.url()).toMatch(/^file:/)
    return page
  }

  try {
    const online = await start()
    await online.evaluate(
      ([keys, settings]) => {
        localStorage.setItem("sunce:keys", keys)
        localStorage.setItem("sunce:settings", settings)
      },
      [JSON.stringify(await createKeys(accounts)), JSON.stringify(defaultSettings)]
    )
    await online.reload()
    await useOnce(online)
    horizon.setMode("all", "down")
    await expectSavedData(await start())
  } finally {
    await app?.close()
  }
})

test("A2: started without network, the data refreshes when it returns", async ({ horizon, startApp }) => {
  await useOnce(await startApp({ accounts }))
  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  await goTo(page, "/account/1")
  await expect(line(page)).toHaveText(/^Not updated since/, { timeout: 20_000 })
  await page.evaluate(() => Object.assign(window, { isSamePage: true }))
  horizon.addPayments(alice.publicKey(), [{ amount: "61" }])

  horizon.setMode("all", "up")
  await expect(page.getByText(/^1,991/).first()).toBeVisible({ timeout: 30_000 })
  await expect(historyRows(page).first()).toHaveAccessibleName(/ 61\.00 XLM$/)
  await expect(line(page)).toHaveText("")
  await expect(button(page, "Send")).toBeEnabled()
  expect(await page.evaluate(() => (window as any).isSamePage)).toBe(true)
})

const failures: Record<string, ServerMode> = { down: "down", slow: "hang", "rate limiting": { status: 429 } }
for (const [name, mode] of Object.entries(failures)) {
  test(`A3: with one server ${name}, every screen loads, and sending and trading work`, async ({
    horizon,
    startApp
  }) => {
    test.setTimeout(120_000)
    // The one that is used first
    horizon.setMode("sdf", mode)
    const page = await startApp({ accounts })
    const alerts = await recordAlerts(page)
    await visitAlice(page)
    await goTo(page, "/account/1/balances")
    await expect(page.getByRole("dialog").getByText("XLM").first()).toBeVisible()

    await goTo(page, "/")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await fillPayment(page)
    await button(page, "Confirm").click()
    await expect.poll(() => applied(horizon).length, { timeout: 20_000 }).toBe(1)
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 })

    const [asset] = Object.keys(horizon.mainnet.latest.accounts.get(alice.publicKey())!.balances).filter(
      id => id !== "native"
    )
    const [code, issuer] = asset.split(":")
    await goTo(page, `/account/1/trade/buy/${issuer}:${code}`)
    await page.locator("input[name=primaryAmountString]").fill("3")
    await page.getByText("Advanced").click()
    await page.getByRole("region").getByRole("textbox").fill("2")
    await button(page, "Place order").click()
    await button(page, "Confirm").click()
    await expect.poll(() => applied(horizon).length, { timeout: 20_000 }).toBe(2)
    expect(await alerts()).toEqual([])
  })
}

test("A4: while all servers fail, saved data stays, marked as old, and the app keeps retrying", async ({
  horizon,
  startApp
}) => {
  test.setTimeout(120_000)
  await useOnce(await startApp({ accounts }))
  horizon.setMode("all", { status: 500 })
  const page = await startApp({ keepStorage: true })
  await expectSavedData(page)

  for (let period = 0; period < 2; period++) {
    const before = horizon.requests.length
    await page.waitForTimeout(20_000)
    expect(horizon.requests.length).toBeGreaterThan(before)
  }
  await expectSavedData(page)
})

test("A5: a downloaded transaction is not downloaded again", async ({ horizon, startApp }) => {
  const first = await startApp({ accounts })
  await useOnce(first)
  const newest = horizon.mainnet.transactions.slice(-1)[0].paging_token

  const start = horizon.requests.length
  // In the same session, and after a restart
  await visitAlice(first)
  const page = await startApp({ keepStorage: true })
  await visitAlice(page)
  await page.waitForTimeout(2000)

  const requests = horizon.requests.slice(start)
  for (const { query } of requests.filter(({ path }) => path === historyPath)) {
    // Asks only for what is newer than everything on the device
    expect([query.get("order"), query.get("cursor")]).toEqual(["asc", newest])
  }
  expect(requests.filter(({ path }) => /^\/transactions\/\w+/.test(path))).toEqual([])
})

test("A6: after a while away, only newer transactions are loaded, without a hole", async ({ horizon, startApp }) => {
  const before = await startApp({ accounts })
  await useOnce(before)
  await before.close()
  horizon.addPayments(alice.publicKey(), payments(130, 61))

  const start = horizon.requests.length
  const page = await startApp({ keepStorage: true })
  // 100 + 1 + 2 + … + 190
  await visitAlice(page, { balance: "18,245", newest: 190 })
  const pages = horizon.requests.slice(start).filter(({ path }) => path === historyPath)
  expect(pages.length).toBeGreaterThan(0)
  expect(pages.filter(({ query }) => query.get("order") !== "asc" || !query.has("cursor"))).toEqual([])
})

test("A7: an idle account causes at most 2 requests a minute", async ({ horizon, startApp }) => {
  test.setTimeout(120_000)
  const page = await startApp({ accounts })
  await visitAlice(page)
  await goTo(page, "/account/1")
  await expect(historyRows(page).first()).toBeVisible()
  await page.waitForTimeout(5000)

  const start = horizon.requests.length
  await page.waitForTimeout(60_000)
  const requests = horizon.requests
    .slice(start)
    .filter(({ path, query, stream }) => !stream && `${path}?${query}`.includes(alice.publicKey()))
  expect(requests.length).toBeLessThanOrEqual(2)
})

test("A9: a payment without an answer is not made twice, and its real outcome is reported", async ({
  horizon,
  startApp
}) => {
  test.setTimeout(150_000)
  const first = await startApp({ accounts })
  await expect(card(first)).toContainText("1,930")
  await fillPayment(first)
  await expect(button(first, "Confirm")).toBeVisible()
  horizon.setMode("all", { posts: "hang" })
  await button(first, "Confirm").click()
  await expect.poll(() => horizon.requests.some(({ method }) => method === "POST")).toBe(true)

  // Restarted instead of waiting. The servers can be read, but do not take the payment
  horizon.setMode("all", { posts: { status: 503 } })
  const page = await startApp({ keepStorage: true })
  // Starts with the account that was open
  await expect(historyRows(page).first()).toBeVisible()
  await fillPayment(page)
  await expect(page.getByText("Last transaction still open")).toBeVisible()
  await expect(button(page, "Continue")).toHaveCount(0)
  await button(page, "Close").click()
  await expect(button(page, "Confirm")).toHaveCount(0)
  expect(applied(horizon)).toHaveLength(0)

  // Now it can never be applied
  horizon.advanceTime(120)
  horizon.setMode("all", "up")
  await goTo(page, "/account/1")
  await expect(notice(page)).toContainText("It was not carried out", { timeout: 40_000 })

  // The next one is applied, but the answer is lost, and the dialog closed
  await fillPayment(page, { amount: "6" })
  await expect(button(page, "Confirm")).toBeVisible()
  // Preparing the submission needs a server, which must not lose that answer
  horizon.setMode("all", { posts: "lose-replies" })
  horizon.setLatency(700)
  const start = horizon.requests.length
  await button(page, "Confirm").click()
  await expect.poll(() => horizon.requests.slice(start).some(({ method }) => method === "POST")).toBe(true)
  horizon.setMode("all", "lose-replies")
  horizon.setLatency(0)
  await expect(checking(page)).toBeVisible({ timeout: 20_000 })
  await expect(button(page, "Retry")).toHaveCount(0)
  await button(page, "Close").click()
  horizon.setMode("all", "up")
  await expect(notice(page)).toContainText("It went through.", { timeout: 30_000 })
  expect(applied(horizon)).toHaveLength(1)
})

test("A10: with old data nothing can be sent, traded or changed until it is refreshed", async ({
  horizon,
  startApp
}) => {
  test.setTimeout(90_000)
  await useOnce(await startApp({ accounts }))
  // Without the current sequence number, a transaction would fail
  horizon.mainnet.latest.accounts.get(alice.publicKey())!.sequence += BigInt(1)
  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })

  const screens = {
    "/account/1": "Send",
    "/account/1/send": "Send now",
    "/account/1/trade/orders": "Cancel order",
    "/account/1/data-entries": "Save changes",
    "/account/1/sign-transaction": "Review"
  }
  for (const [path, name] of Object.entries(screens)) {
    await goTo(page, path)
    await expect(button(page, name)).toBeDisabled()
    await expect(button(page, name)).toHaveAccessibleDescription(unconfirmed)
  }
  expect(horizon.submitted).toEqual([])

  await goTo(page, "/account/1")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  horizon.setMode("all", "up")
  await expect(button(page, "Send")).toBeEnabled({ timeout: 30_000 })
  await fillPayment(page)
  await button(page, "Confirm").click()
  await expect.poll(() => horizon.submitted.map(submission => submission.applied)).toEqual([true])
})

test("A11: removing an account deletes its data from the device", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await useOnce(page)

  const savedKeys = (from: Page) =>
    from.evaluate(async () => {
      const open = indexedDB.open("sunce-cache")
      await new Promise(resolve => (open.onsuccess = resolve))
      const keys: string[] = []
      for (const name of Array.from(open.result.objectStoreNames)) {
        const request = open.result
          .transaction(name)
          .objectStore(name)
          .getAllKeys()
        await new Promise(resolve => (request.onsuccess = resolve))
        keys.push(...request.result.map(key => JSON.stringify(key)))
      }
      open.result.close()
      return keys
    })
  const countOf = async (from: Page, { keypair }: { keypair: Keypair }) =>
    (await savedKeys(from)).filter(key => key.includes(keypair.publicKey())).length
  expect(await countOf(page, accounts[0])).toBeGreaterThan(60)

  await goTo(page, "/account/1/settings/delete")
  await button(page, "Remove").click()
  await button(page, "Confirm").click()
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => countOf(page, accounts[0])).toBe(0)
  expect(await countOf(page, accounts[1])).toBeGreaterThan(0)

  // Nothing that was still running has saved it again
  await page.waitForTimeout(3000)
  const restarted = await startApp({ keepStorage: true })
  await expect(card(restarted, "Bob")).toContainText("100.00 XLM")
  await expect(card(restarted)).toHaveCount(0)
  expect(await countOf(restarted, accounts[0])).toBe(0)
})

test("an update from the last version without saved data keeps everything", async ({ horizon, startApp }, testInfo) => {
  test.setTimeout(120_000)
  const dave = Keypair.random()
  horizon.addAccount({ id: dave.publicKey(), balance: "30", testnet: true })
  const build = testInfo.outputPath("old-build")
  await mkdir(build, { recursive: true })
  extractOldBuild(build)

  const old = await startApp({
    accounts: [accounts[0], { ...accounts[1], password: "secret" }, { keypair: dave, name: "Dave", testnet: true }],
    settings: { hideMemos: true, showDust: true },
    build
  })
  await expect(card(old)).toContainText("1,930")
  await expect(line(old)).toHaveCount(0)
  await goTo(old, "/account/1/send/XLM")
  await expect(old.locator("input[name=destination]")).toBeVisible()
  await goTo(old, "/account/1")
  await expect(old.getByRole("dialog")).toHaveCount(0)
  await old
    .getByRole("button")
    .nth(2)
    .click()
  await old.getByRole("menuitem", { name: "Saved Addresses" }).click()
  await old.getByText("Add address").click()
  await old.locator("input[name=address]").fill(carol)
  await old.locator("input[name=label]").fill("Carol")
  await old
    .getByRole("button", { name: /^(Add|Save)$/ })
    .last()
    .click()

  const stored = (page: Page) => page.evaluate(() => ({ ...localStorage } as Record<string, string>))
  await expect.poll(async () => (await stored(old))["sunce:favorites:mainnet"]).toContain("Carol")
  const before = await stored(old)
  expect(Object.keys(before).filter(key => key.startsWith("caches."))).not.toEqual([])

  // The service worker keeps the old version until the user accepts the update
  const page = await startApp({ keepStorage: true })
  // Starts with the account that was open
  await expect(historyRows(page).first()).toBeVisible()
  await goTo(page, "/")
  await button(page, "Update available").click({ timeout: 30_000 })
  await expect(line(page)).toHaveCount(1, { timeout: 30_000 })

  await expect(card(page)).toContainText("1,930")
  await expect(card(page, "Bob")).toContainText("100.00")
  const after = await stored(page)
  expect(JSON.parse(after["sunce:keys"])).toEqual(JSON.parse(before["sunce:keys"]))
  // The list of accounts was opened since
  const { lastOpenedAccountID, ...settings } = JSON.parse(before["sunce:settings"])
  expect(lastOpenedAccountID).toBe("1")
  expect(JSON.parse(after["sunce:settings"])).toMatchObject(settings)
  expect(JSON.parse(after["sunce:favorites:mainnet"])).toEqual(JSON.parse(before["sunce:favorites:mainnet"]))
  await visitAlice(page)

  // The key with a password still signs
  await fillPayment(page, { account: "2" })
  await expect(page.getByText("Carol").first()).toBeVisible()
  await page.locator("input[type=password]").fill("secret")
  await button(page, "Confirm").click()
  await expect.poll(() => applied(horizon).length).toBe(1)
  await goTo(page, "/account/3")
  await expect(page.getByText("30.00", { exact: true }).first()).toBeVisible()
})
