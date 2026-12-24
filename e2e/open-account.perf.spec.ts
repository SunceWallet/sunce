import { Keypair } from "@stellar/stellar-sdk"
import { mkdir } from "node:fs/promises"
import { expect, extractOldBuild, test } from "./app"

for (const version of ["now", "before offline-first"]) {
  test(`A12: open an account until its history is shown, ${version} @perf`, async ({ horizon, startApp }, testInfo) => {
    const alice = Keypair.random()
    horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 3 })
    // The old version needs another request for each path payment
    const payments = Array.from({ length: 20 }, (_, index) => ({
      amount: String(index + 1),
      pathPayment: index % 3 === 0
    }))
    horizon.addPayments(alice.publicKey(), payments)
    horizon.setLatency(100)

    let build: string | undefined
    if (version !== "now") {
      build = testInfo.outputPath("old-build")
      await mkdir(build, { recursive: true })
      extractOldBuild(build)
    }
    const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }], build })
    const card = page.getByRole("button", { name: "Alice" })
    await expect(card).toContainText("310.00 XLM")

    const start = Date.now()
    await card.click()
    await page.getByText("20.00", { exact: true }).waitFor()
    const duration = Date.now() - start
    testInfo.annotations.push({ type: `perf:open account, ${version}`, description: String(duration) })
    expect(duration).toBeLessThan(3000)
  })
}
