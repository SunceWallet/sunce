import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const [alice, bob, shared] = [Keypair.random(), Keypair.random(), Keypair.random()]
const accounts = [{ keypair: alice, name: "Alice" }]

test.beforeEach(({ horizon }) => {
  for (const testnet of [false, true]) {
    horizon.addAccount({ id: alice.publicKey(), balance: "100", testnet })
    horizon.addAccount({ id: bob.publicKey(), balance: "10", testnet })
  }
})

/** A payment of 7 XLM to Bob */
function payment(horizon: FakeHorizonServers, { source = alice, testnet = false } = {}) {
  const { sequence } = horizon[testnet ? "testnet" : "mainnet"].latest.accounts.get(source.publicKey())!
  return new TransactionBuilder(new Account(source.publicKey(), String(sequence)), {
    fee: "100",
    networkPassphrase: testnet ? Networks.TESTNET : Networks.PUBLIC
  })
    .addOperation(Operation.payment({ amount: "7", asset: Asset.native(), destination: bob.publicKey() }))
    .setTimeout(0)
    .build()
}

const field = (page: Page) => page.getByLabel("Transaction XDR")
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })

async function openForm(page: Page) {
  await page.getByRole("button", { name: "Alice" }).click()
  await page.getByRole("button", { name: "Account menu" }).click()
  await page.getByRole("menuitem", { name: "Sign Transaction" }).click()
  await expect(field(page)).toBeVisible()
}

async function review(page: Page, xdr: string) {
  await field(page).fill(xdr)
  await button(page, "Review").click()
}

test("a pasted transaction is reviewed, signed as it is and submitted", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  const transaction = payment(horizon)
  const xdr = transaction.toXDR()
  await openForm(page)
  await review(page, `\n ${xdr}\n`)
  await expect(page.getByRole("dialog").getByText("7.0000000")).toBeVisible()
  await expect(page.getByText("Account", { exact: true })).toHaveCount(0)

  await test.step("closing the review keeps the XDR", async () => {
    await page.keyboard.press("Escape")
    await expect(button(page, "Confirm")).toHaveCount(0)
    await expect(field(page)).toHaveValue(`\n ${xdr}\n`)
  })

  await button(page, "Review").click()
  await button(page, "Confirm").click()
  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(horizon.submitted).toMatchObject([{ applied: true }])
  const submitted = TransactionBuilder.fromXDR(horizon.submitted[0].envelopeXdr, Networks.PUBLIC) as Transaction
  expect(submitted.hash()).toEqual(transaction.hash())
  await expect(field(page)).toHaveCount(0)
})

test("what cannot be signed is explained at the field", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await openForm(page)

  const signed = payment(horizon)
  signed.sign(alice)
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(bob, "200", signed, Networks.PUBLIC)
  const errors = [
    ["", "This is not a valid transaction XDR."],
    ["hello", "This is not a valid transaction XDR."],
    [payment(horizon).toXDR().slice(0, -8), "This is not a valid transaction XDR."],
    [feeBump.toXDR(), "Fee-bump transactions are not supported."],
    [signed.toXDR(), "This account has already signed this transaction."]
  ]
  for (const [xdr, error] of errors) {
    await review(page, xdr)
    await expect(field(page)).toHaveAccessibleDescription(error)
    await expect(field(page)).toHaveAttribute("aria-invalid", "true")
    await expect(button(page, "Confirm")).toHaveCount(0)
  }

  await review(page, payment(horizon).toXDR())
  await expect(button(page, "Confirm")).toBeVisible()
})

test("on testnet, with a password", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts: [{ ...accounts[0], password: "secret", testnet: true }] })
  await openForm(page)
  await expect(page.getByRole("dialog").getByText("Testnet")).toBeVisible()

  await review(page, payment(horizon, { testnet: true }).toXDR())
  await button(page, "Confirm").click()
  await expect(page.getByText("Password required")).toBeVisible()
  await page.locator("input[type=password]").fill("secret")
  await button(page, "Confirm").click()
  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(horizon.submitted).toMatchObject([{ applied: true }])
})

test("a transaction of a shared account shows its source and goes to the service", async ({
  horizon,
  services,
  startApp
}) => {
  horizon.addAccount({ id: shared.publicKey(), balance: "50", signers: [alice.publicKey(), bob.publicKey()] })
  const page = await startApp({ accounts })
  await openForm(page)
  await review(page, payment(horizon, { source: shared }).toXDR())

  const { length } = shared.publicKey()
  const source = new RegExp(`${shared.publicKey().slice(0, 4)}.*${shared.publicKey().slice(length - 4)}`)
  await expect(page.getByRole("dialog").getByText(source).first()).toBeVisible()
  await button(page, "Confirm").click()
  await expect(page.getByText(/^Waiting for missing signatures/)).toBeVisible()
  expect(services.received).toMatchObject([{ path: "/transactions" }])
  expect(horizon.submitted).toHaveLength(0)
})
