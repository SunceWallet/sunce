import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, snapshots, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const [alice, bob] = [Keypair.random(), Keypair.random()]
const accounts = [{ keypair: alice, name: "Alice" }]
const card = (page: Page) => page.getByRole("button", { name: "Alice" })
const line = (page: Page) => page.locator("[data-status-line]")
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)

type StartApp = (options?: object) => Promise<Page>

/** Starts the app and waits until the balance and one open order are saved */
async function startAndSave(horizon: FakeHorizonServers, startApp: StartApp, options: object = {}) {
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  const page = await startApp({ accounts, ...options })
  await card(page).click()
  await expect(page.getByText("Open orders (1)")).toBeVisible()
  await expect.poll(async () => (await snapshots(page)).length).toBe(2)
  // Otherwise the app starts with the account that was open
  await openPath(page, "/")
  await expect(card(page)).toContainText("100.00 XLM")
  await page.waitForTimeout(500)
  return page
}

/** Reloads with a worker that never starts, and measures how long a balance takes after the name of its account */
async function reloadWithoutWorker(page: Page) {
  await page.addInitScript(() => {
    window.Worker = class extends EventTarget {
      postMessage() {}
      terminate() {}
    } as any
    const seen: Record<string, number> = {}
    Object.assign(window, { seen })
    new MutationObserver(() => {
      const text = document.body?.innerText || ""
      for (const wanted of ["Alice", "100.00"]) {
        if (!seen[wanted] && text.includes(wanted)) seen[wanted] = performance.now()
      }
    }).observe(document, { childList: true, characterData: true, subtree: true })
  })
  await page.reload()
  await expect(page.getByText(/^100\.00/).first()).toBeVisible()
  return page.evaluate(() => (window as any).seen["100.00"] - (window as any).seen.Alice)
}

test("A8: saved balances show within 100 ms, without the servers and the worker @perf", async ({ horizon, startApp }, testInfo) => {
  const page = await startAndSave(horizon, startApp)
  horizon.setMode("all", "hang")
  // Those of the previous page may still arrive
  await page.goto("about:blank")
  await page.waitForTimeout(500)
  await page.goBack()
  await expect(card(page)).toContainText("100.00 XLM")

  const duration = await reloadWithoutWorker(page)
  testInfo.annotations.push({ type: "perf:saved balance after the account name", description: duration.toFixed(0) })
  expect(duration).toBeLessThan(100)
  const before = horizon.requests.length
  await page.waitForTimeout(500)
  expect(horizon.requests).toHaveLength(before)

  // The page of the account does not wait for them either
  await openPath(page, "/account/1")
  await expect(page.getByText("100.00", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Receive" })).toBeEnabled()
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()
})

test("restarted without servers, saved data shows with its age until they are back", async ({ horizon, startApp }) => {
  test.setTimeout(90_000)
  await startAndSave(horizon, startApp)
  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })

  await expect(card(page)).toContainText("100.00 XLM")
  await openPath(page, "/account/1")
  await expect(page.getByText("100.00", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()
  await page.waitForTimeout(15_000)
  await expect(line(page)).toHaveText(/^Not updated since \d+:\d\d/)
  await expect(page.getByRole("progressbar")).toHaveCount(0)
  // A failed lookup of the asset's issuer, for its logo, must not remove them
  await expect(page.getByText("100.00", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Receive" })).toBeEnabled()

  await openPath(page, "/account/1/trade/orders")
  await expect(page.getByRole("button", { name: "Cancel order" })).toBeDisabled()
  await openPath(page, "/account/1")
  await expect(page.getByRole("dialog")).toHaveCount(0)

  horizon.addPayments(alice.publicKey(), [{ amount: "7" }])
  horizon.setMode("all", "up")
  await expect(page.getByText("107.00", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  await expect(line(page)).toHaveText("")
})

test("a check does not confirm a saved balance before the new one arrived", async ({ horizon, startApp }) => {
  const page = await startAndSave(horizon, startApp)
  horizon.addPayments(alice.publicKey(), [{ amount: "7" }])
  let isBlocked = true
  let blocked = 0
  await page.route(/\/accounts\/\w+(\?.*)?$/, route => {
    blocked += Number(isBlocked)
    return isBlocked ? route.abort() : route.continue()
  })
  await page.reload()
  await openPath(page, "/account/1")
  await expect.poll(() => blocked).toBeGreaterThan(2)
  await page.waitForTimeout(2000)
  await expect(page.getByText("100.00", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()

  isBlocked = false
  await expect(page.getByText("107.00", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
})

test("saved data that is read late does not replace what the network says", async ({ horizon, startApp }) => {
  const page = await startAndSave(horizon, startApp)
  await page.addInitScript(() => {
    const { get } = IDBObjectStore.prototype
    // A request that answers 5 s late
    IDBObjectStore.prototype.get = function(this: IDBObjectStore, key: IDBValidKey) {
      const request = get.call(this, key)
      const addEventListener = request.addEventListener.bind(request)
      request.addEventListener = (type: string, listener: any) =>
        addEventListener(type, (event: Event) => {
          setTimeout(() => {
            Object.assign(window, { lateReads: ((window as any).lateReads || 0) + 1 })
            listener.call(request, event)
          }, 5000)
        })
      return request
    }
  })
  // Without a new effect or a worker that saves it first, the old balance stays saved until the page reads it
  horizon.addPayments(alice.publicKey(), [{ amount: "7" }])
  await page.reload()
  await expect(card(page)).toContainText("107.00 XLM", { timeout: 4500 })
  await expect.poll(() => page.evaluate(() => (window as any).lateReads || 0)).toBeGreaterThan(0)
  await page.waitForTimeout(1000)
  await expect(card(page)).toContainText("107.00 XLM")
})

test("an account that was removed meanwhile does not keep its saved balance", async ({ horizon, startApp }) => {
  const page = await startAndSave(horizon, startApp)
  horizon.mainnet.latest.accounts.delete(alice.publicKey())
  await page.reload()
  await expect(card(page)).toContainText("0 XLM")
  await expect(card(page)).not.toContainText("100.00 XLM")
})

test.describe("shows balances from the network", () => {
  test("with an empty database, and for testnet", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addAccount({ id: bob.publicKey(), balance: "50", testnet: true })
    const page = await startApp({ accounts: [...accounts, { keypair: bob, name: "Bob", testnet: true }] })
    await expect(card(page)).toContainText("100.00 XLM")
    await openPath(page, "/account/2")
    await expect(page.getByText("50.00", { exact: true })).toBeVisible()
  })

  for (const [name, breakIt] of Object.entries({
    "a database that fails": () => {
      IDBFactory.prototype.open = () => {
        throw Error("The database is broken")
      }
    },
    "a database that never answers": () => {
      IDBFactory.prototype.open = () => new EventTarget() as any
    }
  })) {
    test(`with ${name}`, async ({ horizon, startApp }) => {
      horizon.addAccount({ id: alice.publicKey(), balance: "100" })
      const page = await startApp({ accounts })
      await page.addInitScript(breakIt)
      await page.reload()
      await expect(card(page)).toContainText("100.00 XLM", { timeout: 5000 })
    })
  }
})

test("a custom server does not remove saved balances at startup", async ({ horizon, startApp }) => {
  await startAndSave(horizon, startApp, {
    settings: { customMainnetHorizonURL: "https://horizon.stellarx.com", useCustomMainnetHorizon: true }
  })
  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  await expect(card(page)).toContainText("100.00 XLM")
  await page.waitForTimeout(3000)
  await expect(card(page)).toContainText("100.00 XLM")
})
