import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()

for (const network of ["public", "testnet"] as const) {
  test(`an open order links to stellar.expert (${network})`, async ({ horizon, startApp }) => {
    const testnet = network === "testnet"
    horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1, testnet })
    const ledger = testnet ? horizon.testnet : horizon.mainnet
    const [offer] = ledger.latest.accounts.get(alice.publicKey())!.offers
    const page = await startApp({ accounts: [{ keypair: alice, name: "Alice", testnet }] })
    await page.evaluate(() => {
      window.open = url => {
        document.title = String(url)
        return null
      }
      window.location.hash = "/account/1/trade/orders"
    })

    await page.getByRole("button", { name: /Price per/ }).click()
    await page.getByRole("button", { name: "Inspect" }).click()
    await expect(page).toHaveTitle(`https://stellar.expert/explorer/${network}/offer/${offer.id}`)
  })
}
