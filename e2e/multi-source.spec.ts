import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const [alice, bob, fresh, shared] = [Keypair.random(), Keypair.random(), Keypair.random(), Keypair.random()]
const accounts = [{ keypair: alice, name: "Alice" }]
const signer = { ed25519PublicKey: alice.publicKey(), weight: 1 }

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addAccount({ id: bob.publicKey(), balance: "10" })
})

/** Opens a link to a transaction of Alice that others have signed already, and confirms it */
async function confirmLink(page: Page, horizon: FakeHorizonServers, operations: any[], signers: Keypair[]) {
  const { sequence } = horizon.mainnet.latest.accounts.get(alice.publicKey())!
  const builder = new TransactionBuilder(new Account(alice.publicKey(), String(sequence)), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
  operations.forEach(operation => builder.addOperation(operation))
  const transaction = builder.setTimeout(0).build()
  if (signers.length > 0) transaction.sign(...signers)

  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  const link = `web+stellar:tx?xdr=${encodeURIComponent(transaction.toEnvelope().toXDR("base64"))}`
  await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
  await page.getByRole("button", { name: "Select" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
}

const paymentOfShared = Operation.payment({
  amount: "5",
  asset: Asset.native(),
  destination: bob.publicKey(),
  source: shared.publicKey()
})

// https://github.com/SunceWallet/sunce/issues/312
test("an account is created and set up in one transaction", async ({ horizon, services, startApp }) => {
  const page = await startApp({ accounts })
  const operations = [
    Operation.createAccount({ destination: fresh.publicKey(), startingBalance: "5" }),
    Operation.setOptions({ masterWeight: 0, signer, source: fresh.publicKey() })
  ]
  await confirmLink(page, horizon, operations, [fresh])

  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(horizon.submitted).toMatchObject([{ applied: true }])
  expect(services.received).toHaveLength(0)
  expect(horizon.mainnet.latest.accounts.get(fresh.publicKey())!.signers).toEqual([
    { key: fresh.publicKey(), weight: 0 },
    { key: alice.publicKey(), weight: 1 }
  ])
})

test("a payment of another account goes to the service if a co-signer is missing", async ({
  horizon,
  services,
  startApp
}) => {
  horizon.addAccount({ id: shared.publicKey(), balance: "50", signers: [alice.publicKey(), bob.publicKey()] })
  const page = await startApp({ accounts })
  await confirmLink(page, horizon, [paymentOfShared], [])

  await expect(page.getByText(/^Waiting for missing signatures/)).toBeVisible()
  expect(services.received).toMatchObject([{ path: "/transactions" }])
  expect(horizon.submitted).toHaveLength(0)
})

test("the same payment is submitted once the co-signer has signed", async ({ horizon, services, startApp }) => {
  horizon.addAccount({ id: shared.publicKey(), balance: "50", signers: [alice.publicKey(), bob.publicKey()] })
  const page = await startApp({ accounts })
  await confirmLink(page, horizon, [paymentOfShared], [bob])

  await expect(page.getByText("Successful", { exact: true })).toBeVisible()
  expect(horizon.submitted).toMatchObject([{ applied: true }])
  expect(services.received).toHaveLength(0)
})

test("some signatures, but not enough, are explained", async ({ horizon, services, startApp }) => {
  horizon.addAccount({ id: shared.publicKey(), balance: "50", signers: [bob.publicKey()] })
  const page = await startApp({ accounts })
  await confirmLink(page, horizon, [paymentOfShared], [bob])

  await expect(page.getByText(/already signed by someone else, but still lacks signatures/)).toBeVisible()
  expect(horizon.submitted).toHaveLength(0)
  expect(services.received).toHaveLength(0)
})
