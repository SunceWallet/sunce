import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { horizonProbeAccountID } from "../src/Generic/lib/horizon-servers"
import { expect, test } from "./app"
import { ServerMode } from "./fake-horizon"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const lobstrURL = "https://horizon.stellar.lobstr.co"

const card = (page: Page) => page.getByRole("button", { name: "Alice" })
const amounts = (count: number) => Array.from({ length: count }, (_, index) => ({ amount: String(index + 1) }))

/** The paths of the app are in the hash, so this does not reload it */
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)

async function expectNoError(page: Page) {
  await expect(page.getByText(/failed|error|did not answer/i)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0)
}

const modes: Record<string, ServerMode> = { down: "down", hang: "hang", "429": { status: 429 } }

for (const [name, mode] of Object.entries(modes)) {
  test(`balance and history show while the first server is: ${name}`, async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addPayments(alice.publicKey(), amounts(5))
    horizon.setMode("sdf", mode)

    const page = await startApp({ accounts })
    await expect(card(page)).toContainText("115.00 XLM")
    await expectNoError(page)
    await card(page).click()
    await expect(page.getByText("5.00", { exact: true })).toBeVisible()
    await expectNoError(page)
  })
}

test("a server with short history never ends the list", async ({ horizon, startApp }) => {
  // The failed servers are asked again after 30 s
  test.setTimeout(90_000)
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  const hashes = horizon.addPayments(alice.publicKey(), amounts(90))
  horizon.setElderLedger("lobstr", horizon.ledgerOf(hashes[13]))

  const page = await startApp({ accounts })
  await card(page).click()
  const rows = page.getByRole("button", { name: /^From .* XLM$/ })
  const loadMore = page.getByRole("button", { name: "Load more" })
  await expect(rows).toHaveCount(15)

  horizon.setMode("sdf", { status: 500 })
  horizon.setMode("stellarx", { status: 500 })
  // The first 50 are on the device, and lobstr has 27 more. A click goes on until it has added 15
  for (const count of [30, 45, 65, 77]) {
    await loadMore.click()
    await expect(rows).toHaveCount(count)
  }
  await expect(loadMore).toBeEnabled()
  // Now lobstr has only an empty page left
  await loadMore.click()
  await page.waitForTimeout(1000)
  await expect(loadMore).toBeEnabled()
  await expect(rows).toHaveCount(77)

  horizon.setMode("all", "up")
  await expect(async () => {
    await loadMore.click({ timeout: 1000 })
    await expect(rows).toHaveCount(90, { timeout: 2000 })
  }).toPass({ timeout: 45_000 })
  await expect(loadMore).toHaveCount(0)
})

test("no other server is contacted if only the own one is allowed", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), amounts(2))
  const others = () => horizon.requests.filter(({ server }) => server !== "lobstr")

  const page = await startApp({
    accounts,
    settings: { useCustomMainnetHorizon: true, onlyCustomMainnetHorizon: true, customMainnetHorizonURL: lobstrURL }
  })
  await expect(card(page)).toContainText("103.00 XLM")
  await card(page).click()
  await expect(page.getByText("2.00", { exact: true })).toBeVisible()

  // Not even when it fails
  horizon.setMode("lobstr", { status: 500 })
  const requestsBefore = horizon.requests.length
  await page.reload()
  await page.waitForTimeout(10_000)
  expect(horizon.requests.length).toBeGreaterThan(requestsBefore)
  expect(others()).toEqual([])
  await expect(page.locator("[data-status-line]")).toHaveText(/^(Updating…|Not updated since .*)$/)
})

test("changing the server keeps live updates", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  // The settings accept only servers that know it
  horizon.addAccount({ id: horizonProbeAccountID, balance: "1" })
  const page = await startApp({ accounts })
  await expect(card(page)).toContainText("100.00 XLM")

  await openPath(page, "/settings/api-server")
  // The last one is that of the dialog, next to the list of settings. Then it adds "Use only this server"
  await page.getByRole("checkbox").last().click()
  await page.getByRole("textbox").fill(lobstrURL)
  await page.getByRole("checkbox").last().click()
  const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem("sunce:settings")!))
  await expect.poll(async () => (await settings()).onlyCustomMainnetHorizon).toBe(true)

  await openPath(page, "/account/1")
  await expect(page.getByText("100.00", { exact: true })).toBeVisible()
  const isStream = ({ server, stream }: { server: string; stream: boolean }) => stream && server === "lobstr"
  await expect.poll(() => horizon.requests.some(isStream)).toBe(true)
  const before = horizon.requests.length

  horizon.addPayments(alice.publicKey(), [{ amount: "23" }])
  await expect(page.getByText("123.00", { exact: true })).toBeVisible()
  expect(horizon.requests.slice(before).filter(({ server }) => server !== "lobstr")).toEqual([])
})

test("a new trustline stays although the first server fails and the next does not know it yet", async ({ horizon, startApp }) => {
  const issuer = Keypair.random().publicKey()
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addAccount({ id: issuer, balance: "100" })
  horizon.advanceTime(1000)
  // So only the predicted update can show the trustline
  for (const server of ["sdf", "stellarx", "lobstr"] as const) horizon.setLag(server, 100)

  const page = await startApp({ accounts })
  await expect(card(page)).toContainText("100.00 XLM")
  await openPath(page, "/account/1/balances/manage")
  await page.getByText("Add Custom Asset").click()
  await page.locator("input[name=asset-code]").fill("NEWCOIN")
  await page.locator("input[name=asset-issuer]").fill(issuer)
  await page.getByRole("button", { name: "Trust Asset" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()

  await expect.poll(() => horizon.submitted.some(({ applied }) => applied)).toBe(true)
  horizon.setMode("sdf", { status: 500 })
  const submittedAt = horizon.requests.length
  await openPath(page, "/account/1/balances")
  await expect(page.getByText("NEWCOIN").first()).toBeVisible()

  const isRefresh = ({ path, server }: { path: string; server: string }) =>
    server === "stellarx" && path === `/accounts/${alice.publicKey()}`
  await page.evaluate(() => window.postMessage("app:resume", "*"))
  await expect.poll(() => horizon.requests.slice(submittedAt).some(isRefresh)).toBe(true)
  await page.waitForTimeout(2000)
  await expect(page.getByText("NEWCOIN").first()).toBeVisible()
})
