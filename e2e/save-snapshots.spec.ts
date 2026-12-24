import { Page } from "@playwright/test"
import { Asset, Keypair } from "@stellar/stellar-sdk"
import { expect, snapshots, test } from "./app"

const [alice, bob, carol] = [Keypair.random(), Keypair.random(), Keypair.random()]
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)
const card = (page: Page, name: string) => page.getByRole("button", { name })

const saved = async (page: Page, type: string, keypair: Keypair) =>
  (await snapshots(page)).find(snapshot => snapshot.type === type && snapshot.accountID === keypair.publicKey())?.value

test("saves balances and orders of the wallet's mainnet accounts, and nothing else", async ({ horizon, startApp }) => {
  // The orders are for an asset of another account
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  horizon.addAccount({ id: bob.publicKey(), balance: "100" })
  horizon.addAccount({ id: carol.publicKey(), balance: "100", testnet: true })
  const page = await startApp({
    accounts: [
      { keypair: alice, name: "Alice" },
      { keypair: bob, name: "Bob" },
      { keypair: carol, name: "Carol", testnet: true }
    ]
  })
  await expect(card(page, "Bob")).toContainText("100.00 XLM")

  const asset = Object.keys(horizon.mainnet.latest.accounts.get(alice.publicKey())!.balances).find(
    id => id !== "native"
  )!
  const [code, issuer] = asset.split(":")
  await openPath(page, "/account/1/balances")
  await expect(page.getByRole("dialog").getByText(code).first()).toBeVisible()
  await openPath(page, `/account/1/balances/${issuer}:${code}`)
  await expect.poll(() => horizon.requests.some(({ path }) => path === `/accounts/${issuer}`)).toBe(true)
  await openPath(page, "/account/3")
  await expect(page.getByRole("heading", { name: "Carol" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  await openPath(page, "/account/2")
  await expect(page.getByRole("heading", { name: "Bob" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  await page.waitForTimeout(1000)

  const keys = (await snapshots(page)).map(({ accountID, type }) => `${type} ${accountID}`)
  const ids = [alice, bob].map(keypair => keypair.publicKey())
  expect(keys.sort()).toEqual([...ids.map(id => `account ${id}`), ...ids.map(id => `offers ${id}`)].sort())
})

test("saves and lists all open orders, also after an update", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 25 })
  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await card(page, "Alice").click()
  await expect(page.getByText("Open orders (25)")).toBeVisible()
  await openPath(page, "/account/1/trade/orders")
  const cancel = page.getByRole("button", { name: "Cancel order" })
  await expect(cancel).toHaveCount(25)
  await expect.poll(async () => (await saved(page, "offers", alice))?.length).toBe(25)

  await cancel.first().click()
  // The list is hidden behind the dialog, so this is the button in there
  await expect(page.getByRole("heading", { name: "Delete buy order" })).toBeVisible()
  await cancel.click()
  await expect(cancel).toHaveCount(24, { timeout: 15_000 })
  await expect.poll(async () => (await saved(page, "offers", alice))?.length).toBe(24)
})

test("a new trustline shows at once, but is saved only when the server has it", async ({ horizon, startApp }) => {
  const asset = new Asset("NEWCOIN", bob.publicKey())
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addAccount({ id: bob.publicKey(), balance: "100" })
  horizon.advanceTime(1000)
  // Account requests are answered without the new ledger
  const servers = ["sdf", "stellarx", "lobstr"] as const
  for (const server of servers) horizon.setLag(server, 100)

  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await expect(card(page, "Alice")).toContainText("100.00 XLM")
  await openPath(page, "/account/1/balances/manage")
  await page.getByText("Add Custom Asset").click()
  await page.locator("input[name=asset-code]").fill(asset.code)
  await page.locator("input[name=asset-issuer]").fill(asset.issuer)
  await page.getByRole("button", { name: "Trust Asset" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect.poll(() => horizon.submitted.some(({ applied }) => applied)).toBe(true)
  await openPath(page, "/account/1/balances")
  await expect(page.getByText("NEWCOIN").first()).toBeVisible()

  const savedCodes = async () => (await saved(page, "account", alice)).balances.map((line: any) => line.asset_code)
  // Long enough for the refresh after the submission
  await page.waitForTimeout(2000)
  expect(await savedCodes()).toEqual([undefined])

  for (const server of servers) horizon.setLag(server, 0)
  await page.evaluate(() => window.postMessage("app:resume", "*"))
  await expect.poll(savedCodes).toEqual(["NEWCOIN", undefined])
  await expect(page.getByText("NEWCOIN").first()).toBeVisible()
})
