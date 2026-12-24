import { Page } from "@playwright/test"
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const signer = { ed25519PublicKey: Keypair.random().publicKey(), weight: 2 }

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
})

async function review(page: Page, ...options: Array<Parameters<typeof Operation.setOptions>[0]>) {
  const builder = new TransactionBuilder(new Account(alice.publicKey(), "0"), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
  options.forEach((option) => builder.addOperation(Operation.setOptions(option)))
  const link = `web+stellar:tx?xdr=${encodeURIComponent(builder.setTimeout(0).build().toEnvelope().toXDR("base64"))}`

  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  await page.goto(`${new URL(page.url()).origin}/?uri=${encodeURIComponent(link)}`)
  await page.getByRole("button", { name: "Select" }).click()
  // The dialog of the request stays open behind this one
  return page.getByRole("dialog")
}

test("a master key weight of 0 is shown next to a new signer", async ({ startApp }) => {
  const page = await startApp({ accounts })
  const dialog = await review(page, { masterWeight: 0 }, { signer })

  await expect(dialog.getByText(/Set master key weight\s*Key weight\s*0/)).toBeVisible()
  await expect(dialog.getByText(/Add signer\s*New signer/)).toBeVisible()
})

test("every change of a single operation is shown", async ({ startApp }) => {
  const page = await startApp({ accounts })
  const dialog = await review(page, {
    homeDomain: "example.org",
    lowThreshold: 0,
    highThreshold: 3,
    masterWeight: 0,
    signer
  })

  await expect(dialog.getByText(/Add signer\s*New signer/)).toBeVisible()
  await expect(dialog.getByText(/Set master key weight\s*Key weight\s*0/)).toBeVisible()
  await expect(dialog.getByText("New key thresholds")).toBeVisible()
  await expect(dialog.getByText(/Low threshold:\s*0\s*High threshold:\s*3/)).toBeVisible()
  await expect(dialog.getByText('Home domain: "example.org"')).toBeVisible()
})
