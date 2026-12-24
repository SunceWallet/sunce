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
    const transaction = new TransactionBuilder(new Account(source, "0"), {
      fee: "100",
      networkPassphrase: Networks.PUBLIC
    })
      .addOperation(Operation.payment({ amount: "7", asset: Asset.native(), destination: bob }))
      .setTimeout(0)
      .build()
    const xdr = encodeURIComponent(transaction.toEnvelope().toXDR("base64"))
    const link = `web+stellar:tx?xdr=${xdr}&replace=${encodeURIComponent(replace)}`

    const page = await startApp({ accounts })
    await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
    await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
    await page.getByRole("button", { name: "Select" }).click()

    expect(await confirm(page, horizon)).toMatchObject([{ type: "payment", amount: "7.0000000", destination: bob }])
  })
}
