import { Keypair } from "@stellar/stellar-sdk"
import { join } from "path"
import { expect, test } from "./app"

const alice = Keypair.random()
// The code from https://github.com/SunceWallet/sunce/issues/269
const destination = "GB6Z2R6BPTE5T54IWPXOQ26YW2PIGECZU6D4LPT5B5MNR2DRL55QYMCG"

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
})

for (const file of ["payment-qr-code.jpg", "transparent-qr-code.png"]) {
  test(`${file} opens its payment`, async ({ startApp }) => {
    const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
    await page.getByRole("button", { name: "Alice" }).click()
    await page.getByRole("button", { name: "Account menu" }).click()
    await page.getByText("Read QR Code").click()

    const chooser = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "Open from file" }).click()
    await (await chooser).setFiles(join(__dirname, "fixtures", file))

    await expect(page.locator("input[name=destination]")).toHaveValue(destination)
    await expect(page.locator("input[name=amount]")).toHaveValue("67.53")
    await expect(page.locator("input[name=memoValue]")).toHaveValue("BP1369p36/util")
  })
}
