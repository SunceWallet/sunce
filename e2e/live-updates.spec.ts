import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, recordNotifications, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const [alice, bob, carol] = [Keypair.random(), Keypair.random(), Keypair.random()]
const accounts = [
  { keypair: alice, name: "Alice" },
  { keypair: bob, name: "Bob" },
  { keypair: carol, name: "Carol" }
]

const effectsOf = (keypair: Keypair) => `/accounts/${keypair.publicKey()}/effects`
const streamsOf = (horizon: FakeHorizonServers, keypair: Keypair) =>
  horizon.requests.filter(({ path, stream }) => stream && path === effectsOf(keypair))

async function openAlice(page: Page, horizon: FakeHorizonServers) {
  await page.getByRole("button", { name: "Alice" }).click()
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible()
  await expect.poll(() => streamsOf(horizon, alice).length).toBeGreaterThan(0)
}

test.beforeEach(({ horizon }) => {
  for (const { keypair } of accounts) {
    horizon.addAccount({ id: keypair.publicKey(), balance: "100" })
    horizon.addPayments(keypair.publicKey(), [{ amount: "1" }])
  }
})

test("idle accounts cause one request a minute, and only the open one has a stream @slow", async ({
  horizon,
  startApp
}) => {
  test.setTimeout(120_000)
  const page = await startApp({ accounts })
  await openAlice(page, horizon)
  await page.waitForTimeout(5000)

  const before = horizon.requests.length
  await page.waitForTimeout(60_000)
  const requests = horizon.requests.slice(before)
  const countOf = (keypair: Keypair) =>
    requests.filter(({ path, query, stream }) => !stream && `${path}?${query}`.includes(keypair.publicKey())).length

  expect(countOf(alice)).toBeGreaterThanOrEqual(1)
  expect(countOf(alice)).toBeLessThanOrEqual(2)
  expect(countOf(bob)).toBe(1)
  expect(countOf(carol)).toBe(1)
  expect(new Set(requests.filter(({ stream }) => stream).map(({ path }) => path))).toEqual(new Set([effectsOf(alice)]))
})

test("a payment to the open account shows within 5 s", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await openAlice(page, horizon)
  await expect(page.getByText("101.00", { exact: true })).toBeVisible()

  horizon.addPayments(alice.publicKey(), [{ amount: "7" }])
  await expect(page.getByText("108.00", { exact: true })).toBeVisible({ timeout: 5000 })
  // In the history, too
  await expect(page.getByRole("button", { name: /^From .* 7\.00 XLM$/ })).toBeVisible({ timeout: 5000 })
})

test("a payment to another account shows with its notification within 70 s @slow", async ({ horizon, startApp }) => {
  test.setTimeout(120_000)
  const page = await startApp({ accounts })
  const shownNotifications = await recordNotifications(page)
  await openAlice(page, horizon)

  horizon.addPayments(bob.publicKey(), [{ amount: "7" }])
  const deadline = Date.now() + 70_000
  await expect.poll(shownNotifications, { timeout: 70_000 }).toEqual(["Received 7.00 XLM"])

  await page.evaluate(() => void (window.location.hash = "/"))
  await expect(page.getByRole("button", { name: "Bob" })).toContainText("108.00 XLM", {
    timeout: Math.max(deadline - Date.now(), 1)
  })
  expect(streamsOf(horizon, bob)).toEqual([])
})

test("the stream follows the open account", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await expect(page.getByRole("button", { name: "Bob" })).toContainText("101.00 XLM")
  expect(horizon.requests.filter(({ stream }) => stream)).toEqual([])
  await openAlice(page, horizon)
  await expect.poll(() => horizon.openStreams()).toEqual([effectsOf(alice)])

  await page.evaluate(() => void (window.location.hash = "/account/2"))
  await expect.poll(() => horizon.openStreams()).toEqual([effectsOf(bob)])

  await page.evaluate(() => void (window.location.hash = "/"))
  await expect.poll(() => horizon.openStreams()).toEqual([])
})

test("app:resume refreshes the open account at once", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await openAlice(page, horizon)
  await page.waitForTimeout(2000)

  const before = horizon.requests.length
  await page.evaluate(() => window.postMessage("app:resume", "*"))
  const paths = () => horizon.requests.slice(before).map(({ path }) => path)
  const account = `/accounts/${alice.publicKey()}`
  await expect
    .poll(paths, { timeout: 2000 })
    .toEqual(expect.arrayContaining([account, `${account}/offers`, `${account}/effects`]))
  // Only looks for changes in the others
  await expect.poll(() => paths().filter(path => path.includes(bob.publicKey()))).toEqual([effectsOf(bob)])
})

test("an account that does not exist yet shows its balance after it is created", async ({ horizon, startApp }) => {
  const dave = Keypair.random()
  const page = await startApp({ accounts: [{ keypair: dave, name: "Dave" }] })
  await page.getByRole("button", { name: "Dave" }).click()
  // The UI has asked by then, and the live updates more than once
  await expect
    .poll(() => horizon.requests.filter(({ path }) => path === `/accounts/${dave.publicKey()}`).length)
    .toBeGreaterThan(2)
  await expect(page.getByText("100.00", { exact: true })).toHaveCount(0)

  horizon.addAccount({ id: dave.publicKey(), balance: "100" })
  await expect(page.getByText("100.00", { exact: true })).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => horizon.openStreams()).toEqual([effectsOf(dave)])
})
