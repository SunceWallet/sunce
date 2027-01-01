import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, historyRows, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const wallet = Keypair.random()
const walletID = wallet.publicKey()
const [bob, carol, dave] = Array.from({ length: 3 }, () => Keypair.random().publicKey())
const accounts = [{ keypair: wallet, name: "Wallet" }]
const xlm = Asset.native()

const short = (id: string) => `${id.slice(0, 6)}…${id.slice(-6)}`
const pay = (destination: string, amount: string) => Operation.payment({ amount, asset: xlm, destination })
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const back = (page: Page) => button(page, "Back").click()
/** The title is only on the page, and hidden from assistive technology while a dialog covers it */
const title = (page: Page) => page.getByRole("dialog").getByText("Your transactions")
const details = (page: Page) => page.getByRole("dialog").getByText("Transaction Hash")
const sentRows = (page: Page) => page.getByRole("button", { name: /^To .* XLM$/ })
const end = (page: Page) => page.getByRole("status").filter({ hasText: /^(That is all|No transactions)/ })
const expectPath = (page: Page, path: string) => expect(page).toHaveURL((url) => url.hash === `#${path}`)

async function openWallet(page: Page) {
  await page.getByRole("button", { name: /^Wallet/ }).click()
  await expect(button(page, "Send")).toBeEnabled()
}

async function saveContacts(page: Page, contacts: Record<string, string>) {
  const items = Object.entries(contacts).map(([address, label]) => [address, { label, updated_at: 1 }])
  await page.evaluate(
    (value) => localStorage.setItem("sunce:favorites:mainnet", value),
    JSON.stringify(Object.fromEntries(items))
  )
  await page.reload()
}

async function openSavedAddresses(page: Page) {
  await button(page, "Account menu").click()
  await page.getByRole("menuitem", { name: "Saved Addresses" }).click()
  await expect(page.getByPlaceholder("Search name or address…")).toBeVisible()
}

async function openPage(page: Page, address: string) {
  await openSavedAddresses(page)
  await page.getByPlaceholder("Search name or address…").fill(address)
  await page.getByRole("button", { name: "Open this address" }).click()
  await expect(title(page)).toBeVisible()
}

/** From somebody else, and large enough not to be hidden */
const addOthers = (horizon: FakeHorizonServers, count: number) =>
  horizon.addPayments(
    walletID,
    Array.from({ length: count }, () => ({ amount: "1" }))
  )

const olderRequests = (horizon: FakeHorizonServers) =>
  horizon.requests
    .filter(({ path, query }) => path === `/accounts/${walletID}/transactions` && query.get("order") === "desc")
    .map(({ query }) => query.get("cursor"))

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: walletID, balance: "1000" })
  for (const id of [bob, carol, dave]) horizon.addAccount({ id, balance: "1000" })
})

test("from a payment to two addresses, each opens its page with its own amount", async ({ horizon, startApp }) => {
  horizon.addTransaction({ from: walletID, operations: [pay(bob, "15"), pay(carol, "40")] })
  const page = await startApp({ accounts })
  await openWallet(page)

  for (const [id, amount] of [
    [bob, "15.00"],
    [carol, "40.00"]
  ]) {
    await sentRows(page).click()
    await expect(details(page)).toBeVisible()
    await button(page, short(id)).first().click()
    await expect(title(page)).toBeVisible()
    await expect(button(page, id)).toBeVisible()
    await expect(sentRows(page)).toHaveCount(1)
    await expect(sentRows(page)).toHaveAccessibleName(new RegExp(`^To\\s${short(id)}.*-\\s${amount}\\s*XLM$`))
    await expect(end(page)).toHaveText(/^That is all since /)

    await test.step("its details show the whole transaction, and lead back", async () => {
      await sentRows(page).click()
      await expect(button(page, short(bob)).first()).toBeVisible()
      await expect(button(page, short(carol)).first()).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(details(page)).toHaveCount(0)
      await expect(title(page)).toBeVisible()
    })

    await test.step("closing the page leads to the transaction, and then to the history", async () => {
      await page.keyboard.press("Escape")
      await expect(details(page)).toBeVisible()
      await expect(page.getByText("Your transactions")).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toHaveCount(0)
      await expectPath(page, "/account/1")
    })
  }
})

test("the address of the open account is copied, and the back button of the browser opens the details again", async ({
  horizon,
  startApp
}) => {
  horizon.addPayments(walletID, [{ amount: "7", from: bob }])
  const page = await startApp({ accounts })
  await openWallet(page)
  await historyRows(page).click()

  await button(page, "Wallet").click()
  await expect(page.getByText("Copied to clipboard.")).toBeVisible()
  await expect(details(page)).toBeVisible()
  await button(page, short(bob)).first().click()
  await expect(title(page)).toBeVisible()
  await page.goBack()
  await expect(details(page)).toBeVisible()
})

test("while signing, a tap copies the address, and an icon saves it", async ({ horizon, startApp }) => {
  horizon.addTransaction({ from: walletID, operations: [pay(bob, "3")] })
  const page = await startApp({ accounts })
  await openWallet(page)
  // The icon has no name
  const saveIcon = button(page, short(bob)).locator("xpath=following-sibling::*[name()='svg']")

  await sentRows(page).click()
  await expect(details(page)).toBeVisible()
  await expect(saveIcon).toHaveCount(0)
  await page.keyboard.press("Escape")

  const { sequence } = horizon.mainnet.latest.accounts.get(walletID)!
  const transaction = new TransactionBuilder(new Account(walletID, String(sequence)), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(pay(bob, "7"))
    .setTimeout(0)
    .build()
  await button(page, "Account menu").click()
  await page.getByRole("menuitem", { name: "Sign Transaction" }).click()
  await page.getByLabel("Transaction XDR").fill(transaction.toXDR())
  await button(page, "Review").click()
  await expect(button(page, "Confirm")).toBeVisible()
  await expect(saveIcon).toHaveCount(1)
  await button(page, short(bob)).click()
  await expect(page.getByText("Copied to clipboard.")).toBeVisible()
  await expect(button(page, "Confirm")).toBeVisible()
  await expect(title(page)).toHaveCount(0)
})

test.describe("from Saved Addresses", () => {
  test("a contact, a pasted address and a wrong checksum", async ({ horizon, startApp }) => {
    horizon.addPayments(walletID, [{ amount: "15", from: bob }])
    const page = await startApp({ accounts })
    await saveContacts(page, { [bob]: "Bob Fischer" })
    await openWallet(page)
    await openSavedAddresses(page)

    await page.getByRole("button", { name: /^Bob Fischer/ }).click()
    await expect(title(page)).toBeVisible()
    await expect(page.getByRole("heading", { name: "Bob Fischer" })).toBeVisible()
    await expect(button(page, bob)).toBeVisible()
    await expect(historyRows(page)).toHaveCount(1)

    await page.keyboard.press("Escape")
    const search = page.getByPlaceholder("Search name or address…")
    await expect(search).toBeVisible()
    await expectPath(page, "/account/1/saved-addresses")
    const openRow = page.getByRole("button", { name: "Open this address" })
    await search.fill(bob)
    await expect(page.getByRole("button", { name: /^Bob Fischer/ })).toBeVisible()
    await expect(openRow).toHaveCount(0)
    await search.fill(carol.slice(0, -1) + (carol.endsWith("A") ? "B" : "A"))
    await expect(page.getByText("No matching record")).toBeVisible()
    await expect(openRow).toHaveCount(0)

    await search.fill(` ${carol} `)
    await openRow.click()
    await expect(page.getByRole("heading", { name: short(carol) })).toBeVisible()
    await expect(end(page)).toHaveText(/^No transactions with this address since /)
    await back(page)
    await expect(search).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expectPath(page, "/account/1")
  })

  test("an address that has to be looked up, and one that does not exist", async ({ horizon, services, startApp }) => {
    services.aliceID = bob
    horizon.addPayments(walletID, [{ amount: "15", from: bob }])
    const page = await startApp({ accounts })
    await saveContacts(page, { "alice*example.org": "Alice", "nobody*example.org": "Nobody" })
    await openWallet(page)

    await openSavedAddresses(page)
    await page.getByRole("button", { name: /^Alice/ }).click()
    await expect(page.getByRole("heading", { name: "Alice" })).toBeVisible()
    await expect(historyRows(page)).toHaveCount(1)
    await button(page, "Send").click()
    await expect(page.locator("input[name=destination]")).toHaveValue("alice*example.org")
    await page.keyboard.press("Escape")
    await expect(title(page)).toBeVisible()

    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: /^Nobody/ }).click()
    await expect(page.getByRole("heading", { name: "Nobody" })).toBeVisible()
    await expect(page.getByRole("alert")).toHaveText("Stellar address not found: nobody*example.org")
    await expect(title(page)).toHaveCount(0)
    await expect(button(page, "Send")).toBeEnabled()
  })

  test("a contact without a page can still be removed", async ({ startApp }) => {
    const broken = carol.slice(0, -1) + (carol.endsWith("A") ? "B" : "A")
    const page = await startApp({ accounts })
    await saveContacts(page, { [broken]: "Typo" })
    await openWallet(page)
    await openSavedAddresses(page)
    await page.getByRole("button", { name: /^Typo/ }).click()
    await button(page, "Remove").click()
    await expect(page.getByPlaceholder("Search name or address…")).toHaveCount(1)
    await expect(page.getByRole("button", { name: /^Typo/ })).toHaveCount(0)
  })
})

test("a hidden sender and a tiny payment are on the page, but not in the history", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "0.001", from: bob }, { amount: "5", from: bob }, { amount: "9" }])
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)
  await expect(historyRows(page)).toHaveCount(2)

  await button(page, "More options").click()
  await page.getByRole("menuitem", { name: "Hide transactions from this sender" }).click()
  await expect(page.getByRole("menuitem")).toHaveCount(0)
  await expect(historyRows(page)).toHaveCount(2)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(historyRows(page)).toHaveCount(1)

  await openPage(page, bob)
  await button(page, "More options").click()
  await expect(page.getByRole("menuitem", { name: "Show transactions from this sender" })).toBeVisible()
})

test("the only match is the oldest of 120 transactions", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "15", from: bob }])
  addOthers(horizon, 119)
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)
  await expect(historyRows(page)).toHaveCount(1)
  await expect(end(page)).toHaveText(/^That is all since /)
  await expect(button(page, "Load more")).toHaveCount(0)
})

test("without a match in 700 transactions, the search pauses", async ({ horizon, startApp }) => {
  addOthers(horizon, 700)
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)

  const expectPause = async () => {
    await expect(page.getByText(/^Searched back to /)).toBeVisible()
    await expect(async () => {
      const before = horizon.requests.length
      await page.waitForTimeout(1000)
      expect(horizon.requests.slice(before).filter(({ query }) => query.get("order") === "desc")).toEqual([])
    }).toPass({ timeout: 20_000 })
    await expect(button(page, "Load more")).toBeEnabled()
    await expect(end(page)).toHaveCount(0)
  }
  await expectPause()
  const requested = olderRequests(horizon).length
  expect(requested).toBeGreaterThanOrEqual(5)
  expect(requested).toBeLessThanOrEqual(8)

  await expect(async () => {
    if ((await end(page).count()) === 0) await button(page, "Load more").click({ timeout: 500 })
    await expect(end(page)).toHaveText(/^No transactions with this address since /, { timeout: 5000 })
  }).toPass({ timeout: 40_000 })

  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.waitForTimeout(1000)
  const cursors = olderRequests(horizon)
  expect(new Set(cursors).size).toBe(cursors.length)
})

test("new payments arrive on the page, also many at once", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "1", from: bob }])
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)
  await expect(historyRows(page)).toHaveCount(1)

  horizon.addPayments(walletID, [
    { amount: "2", from: bob },
    { amount: "3", from: carol }
  ])
  await expect(historyRows(page)).toHaveCount(2)
  await expect(historyRows(page).first()).toHaveAccessibleName(/ 2\.00 XLM$/)

  horizon.addPayments(
    walletID,
    Array.from({ length: 40 }, (_, index) => ({ amount: String(10 + index), from: index % 2 ? bob : carol }))
  )
  await expect(historyRows(page)).toHaveCount(22)
  const names = await historyRows(page).evaluateAll((rows) => rows.map((row) => row.textContent!))
  const amounts = names.map((name) => Number(name.match(/([\d.]+)\s*XLM$/)![1]))
  expect(amounts).toEqual([...Array.from({ length: 20 }, (_, index) => 49 - 2 * index), 2, 1])
})

test("sending from the page leads back to it, with the payment on top", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "1", from: bob }])
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)

  await button(page, "Send").click()
  await expect(page.locator("input[name=destination]")).toHaveValue(bob)
  await back(page)
  await expect(title(page)).toBeVisible()

  await button(page, "Send").click()
  await page.getByRole("button", { name: "Select" }).click()
  await page.getByRole("option", { name: "XLM" }).click()
  await page.getByPlaceholder("Amount").fill("7")
  await button(page, "Send now").click()
  await button(page, "Confirm").click()
  await expect(title(page)).toBeVisible()
  await expect(sentRows(page)).toHaveAccessibleName(/-\s7\.00\s*XLM$/)
  await expect(historyRows(page)).toHaveCount(1)
  expect(horizon.submitted).toMatchObject([{ applied: true }])
  await expect(page.locator("input[name=destination]")).toHaveCount(0)
})

test("a contact is saved, and then edited", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await openWallet(page)
  await openPage(page, bob)
  await expect(end(page)).toHaveText("No transactions with this address")

  await button(page, "Save contact").click()
  await expect(page.locator("input[name=address]")).toHaveValue(bob)
  await expect(button(page, "Remove")).toHaveCount(0)
  await page.locator("input[name=label]").fill("Bob")
  await button(page, "Save").click()
  await expect(page.getByRole("heading", { name: "Bob" })).toBeVisible()
  await expect(button(page, "Save contact")).toHaveCount(0)

  await button(page, "Edit contact").click()
  await expect(page.locator("input[name=label]")).toHaveValue("Bob")
  await expect(button(page, "Remove")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(title(page)).toBeVisible()
})

for (const others of [3, 0]) {
  test(`from a transaction of a hidden sender, with ${others} others in the history`, async ({ horizon, startApp }) => {
    horizon.addTransaction({ from: bob, operations: [pay(walletID, "5"), pay(carol, "6")] })
    if (others) addOthers(horizon, others)
    const page = await startApp({ accounts })
    await page.evaluate((id) => localStorage.setItem("sunce:hidden-senders:mainnet", JSON.stringify({ [id]: {} })), bob)
    await page.reload()
    await page.getByRole("button", { name: /^Wallet/ }).click()
    await expect(historyRows(page)).toHaveCount(others)
    await openPage(page, bob)

    await historyRows(page).click()
    await button(page, short(carol)).first().click()
    await expect(page.getByRole("heading", { name: short(carol) })).toBeVisible()
    await expect(end(page)).toHaveText(/^No transactions with this address since /)
    await page.keyboard.press("Escape")
    await expect(details(page)).toBeVisible()
    await expect(button(page, short(carol)).first()).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expectPath(page, "/account/1")
    await expect(historyRows(page)).toHaveCount(others)
  })
}

test("the way back is the same after details, Send and a reload, and the history keeps its place", async ({
  horizon,
  startApp
}) => {
  horizon.addTransaction({ from: walletID, operations: [pay(bob, "15")] })
  addOthers(horizon, 12)
  const page = await startApp({ accounts })
  await openWallet(page)
  await sentRows(page).scrollIntoViewIfNeeded()
  const position = await sentRows(page).boundingBox()
  await sentRows(page).click()
  await button(page, short(bob)).first().click()
  await expect(title(page)).toBeVisible()

  const expectWayBack = async () => {
    await expect(title(page)).toBeVisible()
    await back(page)
    await expect(details(page)).toBeVisible()
  }

  await sentRows(page).click()
  await expect(details(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(title(page)).toBeVisible()
  await button(page, "Send").click()
  await expect(page.locator("input[name=destination]")).toHaveValue(bob)
  await page.keyboard.press("Escape")
  await expectWayBack()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(await sentRows(page).boundingBox()).toEqual(position)

  await sentRows(page).click()
  await button(page, short(bob)).first().click()
  await expect(title(page)).toBeVisible()
  await page.reload()
  await expectWayBack()
  await button(page, short(bob)).first().click()
  await button(page, "Send").click()
  await page.reload()
  await expect(page.locator("input[name=destination]")).toHaveValue(bob)
  await page.keyboard.press("Escape")
  await expectWayBack()
})

test("offline after a restart, the saved history is searched", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "15", from: bob }])
  addOthers(horizon, 70)
  const online = await startApp({ accounts })
  await openWallet(online)
  await openPage(online, bob)
  await expect(historyRows(online)).toHaveCount(1)
  await expect(end(online)).toBeVisible()

  horizon.setMode("all", "down")
  const page = await startApp({ keepStorage: true })
  await expect(page.getByText("Recent transactions")).toBeVisible()
  await openPage(page, bob)
  await expect(historyRows(page)).toHaveCount(1)
  await expect(end(page)).toHaveText(/^That is all since /)
  await expect(button(page, "Send")).toBeDisabled()
})

test("a failed load is not repeated until Load more is pressed", async ({ horizon, startApp }) => {
  horizon.addPayments(walletID, [{ amount: "15", from: bob }])
  addOthers(horizon, 120)
  const page = await startApp({ accounts })
  await openWallet(page)
  await expect(historyRows(page)).toHaveCount(15)
  horizon.setMode("all", { status: 500 })
  const before = olderRequests(horizon).length

  await openPage(page, bob)
  await expect(page.getByText("Server Error").first()).toBeVisible()
  await page.waitForTimeout(5000)
  // One attempt asks each of the three servers
  expect(olderRequests(horizon).length - before).toBeLessThanOrEqual(3)
  await expect(page.getByText(/^Searched back to /)).toBeVisible()
  await expect(end(page)).toHaveCount(0)

  horizon.setMode("all", "up")
  await button(page, "Load more").click()
  await expect(historyRows(page)).toHaveCount(1)
  await expect(end(page)).toBeVisible()
})
