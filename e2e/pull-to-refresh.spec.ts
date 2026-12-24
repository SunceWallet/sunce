import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, historyRows, snapshots, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const indicator = (page: Page) => page.locator("[data-refresh-indicator]")
const spinner = (page: Page) => page.getByRole("progressbar", { name: "Updating…" })
const openAccount = (page: Page) => page.evaluate(() => void (window.location.hash = "/account/1"))

/** A finger on the first payment. Moves in steps, like a real one */
async function touch(page: Page) {
  const client = await page.context().newCDPSession(page)
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true })
  const box = (await historyRows(page).first().boundingBox())!
  const start = { x: box.x + 100, y: box.y + box.height / 2 }
  const send = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number }[]) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints })

  await send("touchStart", [start])
  return {
    async move(x: number, y: number) {
      for (let step = 1; step <= 10; step++) {
        await send("touchMove", [{ x: start.x + (x * step) / 10, y: start.y + (y * step) / 10 }])
      }
    },
    release: () => send("touchEnd", [])
  }
}

test("pulling the history down refreshes the account", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), Array.from({ length: 20 }, () => ({ amount: "1" })))
  const page = await startApp({ accounts })
  await page.setViewportSize({ width: 390, height: 700 })
  await openAccount(page)
  await expect(historyRows(page)).toHaveCount(15)
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  // The worker ignores requests right after opening the account
  await page.waitForTimeout(2000)
  await expect(indicator(page)).toHaveCount(0)
  const accountRequests = () => horizon.requests.filter(({ path }) => path.endsWith(alice.publicKey())).length
  const before = accountRequests()

  // Too short
  let finger = await touch(page)
  await finger.move(0, 100)
  await expect(indicator(page)).toBeVisible()
  await expect(spinner(page)).toHaveCount(0)
  await finger.release()
  await expect(indicator(page)).toHaveCount(0)

  // Sideways
  finger = await touch(page)
  await finger.move(200, 150)
  await expect(indicator(page)).toHaveCount(0)
  await finger.release()

  // Scrolls up instead, as the list is not at its top
  await historyRows(page).nth(10).scrollIntoViewIfNeeded()
  finger = await touch(page)
  await finger.move(0, 60)
  await expect(indicator(page)).toHaveCount(0)
  await finger.release()
  await historyRows(page).first().evaluate(row => (row.closest("section")!.scrollTop = 0))
  await page.waitForTimeout(500)
  expect(accountRequests()).toBe(before)

  horizon.setLatency(1500)
  finger = await touch(page)
  await finger.move(0, 180)
  await finger.release()
  await expect(spinner(page)).toBeVisible()
  await expect.poll(accountRequests).toBeGreaterThan(before)
  await expect(spinner(page)).toHaveCount(0, { timeout: 5000 })
  // Releasing did not click on the payment
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("pulling shows an order from another device, which has no effects", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  horizon.addPayments(alice.publicKey(), [{ amount: "1" }])
  const page = await startApp({ accounts })
  await openAccount(page)
  await expect(historyRows(page)).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  // The worker ignores requests right after opening the account
  await page.waitForTimeout(2000)

  const { balances, sequence } = horizon.mainnet.latest.accounts.get(alice.publicKey())!
  const [code, issuer] = Object.keys(balances)
    .find(asset => asset !== "native")!
    .split(":")
  const order = new TransactionBuilder(new Account(alice.publicKey(), String(sequence)), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(
      Operation.manageSellOffer({ amount: "10", buying: new Asset(code, issuer), price: "0.5", selling: Asset.native() })
    )
    .setTimeout(0)
    .build()
  order.sign(alice)
  expect(horizon.mainnet.submit(order.toEnvelope().toXDR("base64")).applied).toBe(true)
  const orderRow = page.getByRole("button", { name: /^Place order: Sell 10.00 XLM/ })
  await page.waitForTimeout(2000)
  await expect(orderRow).toHaveCount(0)

  const finger = await touch(page)
  await finger.move(0, 180)
  await finger.release()
  await expect(orderRow).toHaveCount(1)
})

test("the spinner stops if the servers do not answer", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "1" }])
  const page = await startApp({ accounts })
  await openAccount(page)
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  await page.waitForTimeout(2000)

  horizon.setMode("all", "down")
  const finger = await touch(page)
  await finger.move(0, 180)
  await finger.release()
  await expect(spinner(page)).toBeVisible()
  await page.waitForTimeout(5000)
  await expect(spinner(page)).toBeVisible()
  await expect(spinner(page)).toHaveCount(0, { timeout: 8000 })
})

test("updating saved data in the background shows the same spinner", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "1" }])
  await openAccount(await startApp({ accounts }))
  const firstPage = await startApp({ keepStorage: true })
  await openAccount(firstPage)
  await expect(historyRows(firstPage)).toHaveCount(1)
  await expect.poll(async () => (await snapshots(firstPage)).length).toBeGreaterThanOrEqual(2)

  horizon.setLatency(3000)
  const page = await startApp({ keepStorage: true })
  await openAccount(page)
  await expect(spinner(page)).toBeVisible()
  await expect(page.locator("[data-status-line]")).toHaveText("Updating…")
  // Only screen readers get the text, so the list does not move
  expect((await page.locator("[data-status-line]").boundingBox())!.height).toBeLessThanOrEqual(1)
  await expect(spinner(page)).toHaveCount(0, { timeout: 15_000 })
})
