import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, historyRows, test } from "./app"

const alice = Keypair.random()
const id = alice.publicKey()
const DAY = 24 * 60 * 60

/** The headings and payments of the history, from top to bottom */
const list = (page: Page) =>
  page.locator("li, [role=button]").evaluateAll((all) =>
    all
      .map((row) => row.textContent!.replace(/\s/g, " "))
      .map(
        (text) =>
          text
            .match(/^From.*?(now|\d+ (?:min|h) ago|\d+:\d\d [AP]M)-? ?([\d.]+) ?XLM$/)
            ?.slice(1)
            .join(", ") || text
      )
      .filter((text) => /^(Today|Yesterday|[A-Z][a-z]+ \d+(, \d+)?|.* (XLM|[\d.]+))$/.test(text))
  )

test("each day has a heading, and its payments a relative time or the time of day", async ({ horizon, startApp }) => {
  horizon.addAccount({ id, balance: "100" })
  horizon.addPayments(id, [{ amount: "1" }, { amount: "2" }])
  horizon.advanceTime(2 * DAY)
  horizon.addPayments(id, [{ amount: "3" }])
  horizon.advanceTime(DAY)
  horizon.addPayments(id, [{ amount: "4" }, { amount: "5" }])

  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  const [oldest, , , , newest] = horizon.mainnet.transactions.slice(-5).map((tx) => new Date(tx.created_at))
  const now = newest.getTime() + 30_000
  const time = oldest.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ")
  const year = new Date(now).getFullYear() === oldest.getFullYear() ? undefined : "numeric"
  const date = oldest.toLocaleDateString("en-US", { day: "numeric", month: "long", year })
  await page.clock.setFixedTime(now)
  await page.getByRole("button", { name: "Alice" }).click()
  await expect(historyRows(page)).toHaveCount(5)

  const older = [date, `${time}, 2.00`, `${time}, 1.00`]
  expect(await list(page)).toEqual(["Today", "now, 5.00", "now, 4.00", "Yesterday", `${time}, 3.00`, ...older])

  await test.step("the headings change at midnight, without opening the account again", async () => {
    await page.clock.setFixedTime(now + DAY * 1000)
    await expect.poll(() => list(page), { timeout: 40_000 }).toContain("Yesterday")
    await expect.poll(async () => (await list(page))[0], { timeout: 40_000 }).toBe("Yesterday")
    await expect.poll(async () => (await list(page))[1]).toMatch(/[AP]M, 5\.00$/)
  })
})
