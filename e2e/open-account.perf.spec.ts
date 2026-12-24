import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

test("open an account until its history is shown @perf", async ({ horizon, startApp }, testInfo) => {
  const alice = Keypair.random()
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 3 })
  // Each path payment needs another request, for its effects
  const payments = Array.from({ length: 20 }, (_, index) => ({ amount: String(index + 1), pathPayment: index % 3 === 0 }))
  horizon.addPayments(alice.publicKey(), payments)
  horizon.setLatency(100)

  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  const card = page.getByRole("button", { name: "Alice" })
  await expect(card).toContainText("310.00 XLM")

  const start = Date.now()
  await card.click()
  await page.getByText("20.00", { exact: true }).waitFor()
  testInfo.annotations.push({ type: "perf:open account", description: String(Date.now() - start) })
})
