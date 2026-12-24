import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const alice = Keypair.random()
const bob = Keypair.random().publicKey()
const accounts = [{ keypair: alice, name: "Alice" }]

async function open(page: Page, path: string) {
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  // The paths of the app are in the hash, so this does not reload it
  await page.evaluate(hash => void (window.location.hash = hash), path)
}

async function confirm(page: Page, horizon: FakeHorizonServers) {
  const confirmButton = page.getByRole("button", { name: "Confirm" })
  await expect(confirmButton).toBeVisible()
  await confirmButton.click()
  await expect.poll(() => horizon.submitted.length).toBe(1)

  const [{ applied, envelopeXdr }] = horizon.submitted
  expect(applied).toBe(true)
  return (TransactionBuilder.fromXDR(envelopeXdr, Networks.PUBLIC) as Transaction).operations
}

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.setMode("sdf", "down")
})

for (const exists of [true, false]) {
  test(`a payment to ${exists ? "an existing" : "a new"} account`, async ({ horizon, startApp }) => {
    if (exists) horizon.addAccount({ id: bob, balance: "10" })
    const page = await startApp({ accounts })
    await open(page, "/account/1/send/XLM")
    await page.locator("input[name=destination]").fill(bob)
    await page.locator("input[name=amount]").fill("5")
    await page.getByRole("button", { name: "Send now" }).click()

    expect(await confirm(page, horizon)).toMatchObject([
      exists
        ? { type: "payment", amount: "5.0000000", destination: bob }
        : { type: "createAccount", startingBalance: "5.0000000", destination: bob }
    ])
  })
}

test.describe("other assets", () => {
  const issuer = Keypair.random().publicKey()
  const otherIssuer = Keypair.random().publicKey()
  const held = [`AAA:${issuer}`, `BBB:${issuer}`, `USDC:${otherIssuer}`, `USDC:${issuer}`]

  function trust(horizon: FakeHorizonServers, id: string, assets: string[]) {
    const { balances } = horizon.mainnet.latest.accounts.get(id)!
    for (const asset of assets) balances[asset] = { balance: BigInt(100_0000000), limit: BigInt(1000_0000000) }
  }
  const options = (page: Page) => page.getByRole("option").filter({ hasText: /AAA|BBB|USDC|XLM|receive/ })
  // The logo repeats the code
  const row = (code: string, shownIssuer = "") =>
    new RegExp(`^(${code})+${shownIssuer && `${shownIssuer.slice(0, 4)}…${shownIssuer.slice(-4)}`}[\\d.]+$`)
  const openList = (page: Page) => page.locator("form [aria-haspopup=listbox]").click()

  test.beforeEach(({ horizon }) => trust(horizon, alice.publicKey(), held))

  test("the list starts with what the recipient can receive", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: bob, balance: "10" })
    trust(horizon, bob, [`AAA:${otherIssuer}`, `USDC:${issuer}`])
    const page = await startApp({ accounts })
    await open(page, "/account/1/send")

    // Nothing is known without a recipient, except that there are two USDC
    await openList(page)
    await expect(options(page)).toHaveCount(5)
    await expect(options(page).filter({ hasText: "…" })).toHaveText([/^USDC/, /^USDC/])
    await expect(page.getByText("Recipient can't receive these")).toHaveCount(0)
    await expect(page.locator("[role=option][aria-disabled=true]")).toHaveCount(0)
    await page.keyboard.press("Escape")

    await page.locator("input[name=destination]").fill(bob)
    await expect(async () => {
      await openList(page)
      try {
        await expect(page.getByText("Recipient can't receive these")).toBeVisible({ timeout: 500 })
      } catch (error) {
        await page.keyboard.press("Escape")
        throw error
      }
    }).toPass()
    await expect(options(page)).toHaveText([
      row("USDC", issuer),
      row("XLM"),
      "Recipient can't receive these",
      // The recipient has another AAA
      row("AAA", issuer),
      row("BBB"),
      row("USDC", otherIssuer)
    ])
    await expect(page.locator("[role=option][aria-disabled=true]")).toHaveCount(3)

    await options(page).first().click()
    await page.locator("input[name=amount]").fill("5")
    await page.getByRole("button", { name: "Send now" }).click()
    expect(await confirm(page, horizon)).toMatchObject([{ type: "payment", asset: { code: "USDC", issuer } }])
  })

  test("an asset chosen before the recipient", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: bob, balance: "10" })
    const page = await startApp({ accounts })
    await open(page, `/account/1/send/${issuer}:AAA`)
    await page.locator("input[name=destination]").fill(bob)
    await page.locator("input[name=amount]").fill("5")
    const text = "The recipient cannot receive AAA from this issuer."
    await expect(page.locator("form").getByText(text)).toBeVisible()

    await page.getByRole("button", { name: "Send now" }).click()
    await expect(page.getByText(text)).toHaveCount(2)
    await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0)

    // The note is from before, but sending looks again
    trust(horizon, bob, [`AAA:${issuer}`])
    await page.getByRole("button", { name: "Send now" }).click()
    expect(await confirm(page, horizon)).toMatchObject([{ type: "payment", asset: { code: "AAA", issuer } }])
  })

  test("only XLM for a new account", async ({ startApp }) => {
    const page = await startApp({ accounts })
    await open(page, `/account/1/send/${issuer}:AAA`)
    await page.locator("input[name=destination]").fill(bob)
    await expect(page.locator("form").getByText("the destination account does not exist yet")).toBeVisible()
    await openList(page)
    await expect(options(page)).toHaveText([/^XLM/, "Recipient can't receive these", /^AAA/, /^BBB/, /^USDC/, /^USDC/])
    await expect(page.locator("[role=option][aria-disabled=true]")).toHaveCount(4)
  })
})

test("a trade", async ({ horizon, startApp }) => {
  // The same account again, now with an offer and the trustline for it
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  const page = await startApp({ accounts })
  const [code, issuer] = Object.keys(horizon.mainnet.latest.accounts.get(alice.publicKey())!.balances)
    .find(asset => asset !== "native")!
    .split(":")
  await open(page, `/account/1/trade/buy/${issuer}:${code}`)
  await page.locator("input[name=primaryAmountString]").fill("3")
  await page.getByText("Advanced").click()
  await page.getByRole("region").getByRole("textbox").fill("2")
  await page.getByRole("button", { name: "Place order" }).click()

  expect(await confirm(page, horizon)).toMatchObject([
    { type: "manageBuyOffer", buyAmount: "3.0000000", price: "2", buying: { code }, selling: { code: "XLM" } }
  ])
})

test("a data entry", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await open(page, "/account/1/data-entries")
  await page.getByPlaceholder("my_key").fill("color")
  await page.getByPlaceholder("Value").last().fill("blue")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await page.getByRole("button", { name: "Save changes" }).click()

  const [operation] = await confirm(page, horizon)
  expect(operation).toMatchObject({ type: "manageData", name: "color" })
  expect(String((operation as Operation.ManageData).value)).toBe("blue")
})

/** A payment of 7 XLM to Bob, for a link */
function paymentXdr(source: string) {
  const transaction = new TransactionBuilder(new Account(source, "0"), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(Operation.payment({ amount: "7", asset: Asset.native(), destination: bob }))
    .setTimeout(0)
    .build()
  return encodeURIComponent(transaction.toEnvelope().toXDR("base64"))
}

for (const [title, source, replace] of [
  ["the sequence number of the account", alice.publicKey(), "seqNum:seqNum;seqNum:sequence number"],
  ["another ID for the sequence number", alice.publicKey(), "seqNum:Y;Y:sequence number"],
  [
    "other IDs for the source account and the sequence number",
    Keypair.random().publicKey(),
    "sourceAccount:X,seqNum:Y;X:account to pay from,Y:sequence number"
  ]
]) {
  test(`a SEP-7 link, with ${title}`, async ({ horizon, startApp }) => {
    horizon.addAccount({ id: bob, balance: "10" })
    const link = `web+stellar:tx?xdr=${paymentXdr(source)}&replace=${encodeURIComponent(replace)}`

    const page = await startApp({ accounts })
    await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
    await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
    await page.getByRole("button", { name: "Select" }).click()

    expect(await confirm(page, horizon)).toMatchObject([{ type: "payment", amount: "7.0000000", destination: bob }])
  })
}

for (const [type, params, action] of [
  ["tx", `xdr=${paymentXdr(alice.publicKey())}`, "Select"],
  ["pay", `destination=${bob}&amount=7`, "Send now"]
]) {
  test(`a SEP-7 ${type} link that opens before the accounts are loaded`, async ({ horizon, startApp }) => {
    horizon.addAccount({ id: bob, balance: "10" })
    const link = `web+stellar:${type}?${params}`

    const page = await startApp({ accounts })
    // Its cache would answer instead of the route
    await page.evaluate(async () => (await navigator.serviceWorker.ready).unregister())
    let delayed = 0
    // The code that reads the link and the key store. Once the rest of the app is there, the link is faster
    await page.route(/\/web-[^/]+\.js$/, async route => {
      delayed++
      await new Promise(resolve => setTimeout(resolve, 2000))
      await route.continue()
    })
    await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)

    await expect(page.getByRole("button", { name: action })).toBeEnabled()
    expect(delayed).toBeGreaterThan(0)
  })
}

test.describe("a SEP-7 link that says who signs", () => {
  const carol = Keypair.random()
  const replacements = {
    "the source account": "sourceAccount:X,seqNum:Y;X:account to pay from,Y:sequence number",
    "only the sequence number": "seqNum:Y;Y:sequence number"
  }

  for (const [title, replace] of Object.entries(replacements)) {
    const open = async (page: Page, pubkey: string) => {
      const link = `web+stellar:tx?xdr=${paymentXdr(carol.publicKey())}&replace=${encodeURIComponent(replace)}&pubkey=${pubkey}`
      await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
    }

    test(`replacing ${title}, preselects that account`, async ({ horizon, startApp }) => {
      horizon.addAccount({ id: bob, balance: "10" })
      horizon.addAccount({ id: carol.publicKey(), balance: "100" })
      const page = await startApp({ accounts: [...accounts, { keypair: carol, name: "Carol" }] })
      await open(page, carol.publicKey())
      const select = page.getByRole("button", { name: "Select" })
      await expect(select).toBeEnabled()
      await expect.soft(page.getByRole("dialog").getByRole("radio")).toBeChecked()
      await select.click()

      await confirm(page, horizon)
      const transaction = TransactionBuilder.fromXDR(horizon.submitted[0].envelopeXdr, Networks.PUBLIC) as Transaction
      expect(transaction.source).toBe(carol.publicKey())
      expect(transaction.signatures.map(signature => carol.verify(transaction.hash(), signature.signature()))).toEqual([true])
    })

    test(`replacing ${title}, cannot be used without that account`, async ({ startApp }) => {
      const page = await startApp({ accounts })
      await open(page, carol.publicKey())
      await expect.soft(page.getByRole("dialog").getByText(carol.publicKey())).toBeVisible()
      await expect(page.getByRole("button", { name: "Select" })).toBeDisabled()
    })
  }
})
