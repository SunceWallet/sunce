import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers, ServerMode } from "./fake-horizon"

const [alice, bob] = [Keypair.random(), Keypair.random()]
const carol = Keypair.random().publicKey()
const accounts = [
  { keypair: alice, name: "Alice" },
  { keypair: bob, name: "Bob" }
]
const stellarGuard = "GCVHEKSRASJBD6O2Z532LWH4N2ZLCBVDLLTLKSYCSMBLOYTNMEEGUARD"
const refusePosts: ServerMode = { posts: { status: 503 } }

const applied = (horizon: FakeHorizonServers) => horizon.submitted.filter(submission => submission.applied)
const confirmButton = (page: Page) => page.getByRole("button", { name: "Confirm" })
const checking = (page: Page) => page.getByRole("dialog").getByText("Checking whether it went through")
const notice = (page: Page) => page.locator("[role=status]:not([data-status-line])")

test.beforeEach(({ horizon }) => {
  for (const { keypair } of accounts) horizon.addAccount({ id: keypair.publicKey(), balance: "100" })
  horizon.addAccount({ id: carol, balance: "10" })
})

const goTo = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)

async function preparePayment(page: Page, { account = "1", amount = "5", destination = carol } = {}) {
  // Leaves a form that is still open
  await goTo(page, "/")
  await expect(page.getByRole("button", { name: "Bob" })).toContainText("XLM")
  await goTo(page, `/account/${account}/send/XLM`)
  await page.locator("input[name=destination]").fill(destination)
  await page.locator("input[name=amount]").fill(amount)
  await page.getByRole("button", { name: "Send now" }).click()
}

/** Confirms, and changes the servers when the transaction has reached the first one, which has not handled it yet */
async function confirmAndThen(page: Page, horizon: FakeHorizonServers, mode: "down" | "lose-replies") {
  await expect(confirmButton(page)).toBeVisible()
  // The app looks up the account before it sends, which must work. "down" also cuts the connection of the submission
  horizon.setMode("all", mode === "down" ? "up" : { posts: mode })
  horizon.setLatency(700)
  await confirmButton(page).click()
  await expect.poll(() => horizon.requests.some(({ method }) => method === "POST"), { intervals: [20] }).toBe(true)
  horizon.setMode("all", mode)
  horizon.setLatency(0)
}

test.describe("the answer is lost", () => {
  test("the dialog waits for the outcome", async ({ horizon, startApp }) => {
    const page = await startApp({ accounts })
    await preparePayment(page)
    await confirmAndThen(page, horizon, "lose-replies")
    await expect(checking(page)).toBeVisible()
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0)

    horizon.setMode("all", "up")
    await expect(page.getByText("Successful", { exact: true })).toBeVisible({ timeout: 20_000 })
    // The form closes, and the account does not repeat what the dialog has shown
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(notice(page)).toBeEmpty()
    expect(await page.evaluate(() => localStorage.getItem("sunce:pending-submissions"))).toBe("[]")
    expect(applied(horizon)).toHaveLength(1)
  })

  test("the account shows the outcome after a reload", async ({ horizon, startApp }) => {
    const page = await startApp({ accounts })
    await preparePayment(page)
    await confirmAndThen(page, horizon, "lose-replies")
    await expect(checking(page)).toBeVisible()

    await goTo(page, "/account/1")
    await page.reload()
    horizon.setMode("all", "up")
    await expect(notice(page)).toContainText("It went through.", { timeout: 20_000 })
    await notice(page).getByRole("button", { name: "Close" }).click()
    await expect(notice(page)).toBeEmpty()
    expect(await page.evaluate(() => localStorage.getItem("sunce:pending-submissions"))).toBe("[]")
    expect(applied(horizon)).toHaveLength(1)
  })

  test("the account shows the outcome if the dialog was closed", async ({ horizon, startApp }) => {
    const page = await startApp({ accounts })
    await preparePayment(page)
    await confirmAndThen(page, horizon, "lose-replies")
    await expect(checking(page)).toBeVisible()
    await page.getByRole("button", { name: "Close" }).click()
    await expect(checking(page)).toHaveCount(0)
    await expect(page.locator("input[name=amount]")).toBeVisible()

    horizon.setMode("all", "up")
    // The form closes once it is known
    await expect(page.locator("input[name=amount]")).toHaveCount(0, { timeout: 20_000 })
    await expect(notice(page)).toContainText("It went through.")
    expect(applied(horizon)).toHaveLength(1)
  })

  test("a payment that failed in the ledger is reported as failed", async ({ horizon, startApp }) => {
    const newAccount = Keypair.random().publicKey()
    const page = await startApp({ accounts })
    await preparePayment(page, { destination: newAccount })
    await expect(confirmButton(page)).toBeVisible()
    // It would be created by the payment
    horizon.addAccount({ id: newAccount, balance: "10" })

    await confirmAndThen(page, horizon, "lose-replies")
    await expect(checking(page)).toBeVisible()
    horizon.setMode("all", "up")
    await expect(page.getByText("op_already_exists")).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0)
    await page.getByRole("button", { name: "Close" }).click()
    await expect(notice(page)).toBeEmpty()
  })
})

test("a second payment waits until the first one cannot be applied anymore", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await preparePayment(page)
  await confirmAndThen(page, horizon, "down")
  await expect(checking(page)).toBeVisible({ timeout: 20_000 })
  await page.getByRole("button", { name: "Close" }).click()

  // Preparing another payment needs the servers. The first one still does not get through
  horizon.setMode("all", refusePosts)
  await preparePayment(page)
  await expect(page.getByText("Last transaction still open")).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0)
  await page.getByRole("button", { name: "Close" }).click()
  await expect(confirmButton(page)).toHaveCount(0)

  await preparePayment(page, { account: "2" })
  await expect(confirmButton(page)).toBeVisible()
  expect(applied(horizon)).toHaveLength(0)

  horizon.advanceTime(120)
  horizon.setMode("all", "up")
  await goTo(page, "/account/1")
  await expect(notice(page)).toContainText("It was not carried out", { timeout: 30_000 })

  await preparePayment(page, { amount: "6" })
  await confirmButton(page).click()
  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(applied(horizon)).toHaveLength(1)
})

test("an open transaction with a long lifetime only leads to a warning", async ({ horizon, startApp }) => {
  const { sequence } = horizon.mainnet.latest.accounts.get(alice.publicKey())!
  const transaction = new TransactionBuilder(new Account(alice.publicKey(), String(sequence)), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(Operation.payment({ amount: "7", asset: Asset.native(), destination: carol }))
    .setTimeout(30 * 24 * 60 * 60)
    .build()
  const link = `web+stellar:tx?xdr=${encodeURIComponent(transaction.toEnvelope().toXDR("base64"))}`

  const page = await startApp({ accounts })
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
  await page.getByRole("button", { name: "Select" }).click()
  await expect(confirmButton(page)).toBeVisible()
  horizon.setMode("all", refusePosts)
  await confirmButton(page).click()
  await expect(checking(page)).toBeVisible({ timeout: 20_000 })
  await page.getByRole("button", { name: "Close" }).click()
  await page.goto(new URL(page.url()).origin)

  await preparePayment(page)
  await expect(page.getByText("you may pay twice")).toBeVisible()
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(confirmButton(page)).toBeVisible()
})

test("an error before anything was sent can be retried", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await preparePayment(page)
  await expect(confirmButton(page)).toBeVisible()
  horizon.setMode("all", { status: 500 })
  await confirmButton(page).click()
  const retry = page.getByRole("button", { name: "Retry" })
  await expect(retry).toBeVisible({ timeout: 20_000 })

  horizon.setMode("all", "up")
  await retry.click()
  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(applied(horizon)).toHaveLength(1)
})

test("a clear rejection is final at once", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await preparePayment(page)
  await expect(confirmButton(page)).toBeVisible()
  // Now the sequence number is used
  horizon.addPayments(bob.publicKey(), [{ amount: "1", from: alice.publicKey() }])
  await confirmButton(page).click()
  await expect(page.getByText(/sequence|tx_bad_seq/i)).toBeVisible()
  await page.getByRole("button", { name: "Close" }).click()
  await expect(notice(page)).toBeEmpty()

  // So the next one is not blocked
  await preparePayment(page)
  await expect(confirmButton(page)).toBeVisible()
  expect(applied(horizon)).toHaveLength(0)
})

for (const { name, signer, host, path } of [
  { name: "a second signer", signer: Keypair.random().publicKey(), host: "v1.multisig.sunce.app", path: "/transactions" },
  { name: "StellarGuard", signer: stellarGuard, host: "stellarguard.me", path: "/api/transactions" }
]) {
  test(`a payment that needs ${name} goes only to its service`, async ({ horizon, services, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100", signers: [signer] })
    const page = await startApp({ accounts })
    await preparePayment(page)
    await confirmButton(page).click()
    await expect(page.getByText(/^Waiting for (missing signatures|authorization)/)).toBeVisible()
    expect(services.received).toMatchObject([{ host, path }])
    expect(horizon.submitted).toHaveLength(0)
    await expect(notice(page)).toBeEmpty()
  })
}
