import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const effectsPath = `/accounts/${alice.publicKey()}/effects`

const effectStreams = (horizon: FakeHorizonServers) =>
  horizon.requests.filter(({ path, stream }) => stream && path === effectsPath)

test("the effect stream starts at the latest effect", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "1" }, { amount: "2" }])

  await startApp({ accounts })
  await expect.poll(() => effectStreams(horizon).length).toBeGreaterThan(0)
  const latestEffect = horizon.mainnet.effects.filter(({ account }) => account === alice.publicKey()).pop()!
  expect(effectStreams(horizon)[0].query.get("cursor")).toBe(latestEffect.paging_token)
})

test("notifies once about a new payment, and never about an old one", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "7" }])

  const page = await startApp({ accounts })
  await page.addInitScript(() => {
    const shown: string[] = []
    class NotificationRecorder extends EventTarget {
      static permission = "granted"
      static requestPermission = async () => "granted"
      constructor(title: string, options: { body: string }) {
        super()
        shown.push(options.body)
      }
    }
    Object.assign(window, { Notification: NotificationRecorder, shownNotifications: shown })
  })
  await page.reload()
  const shown = () => page.evaluate(() => (window as any).shownNotifications as string[])

  await expect(page.getByRole("button", { name: "Alice" })).toContainText("107.00 XLM")
  await page.waitForTimeout(5000)
  expect(await shown()).toEqual([])

  horizon.addPayments(alice.publicKey(), [{ amount: "23" }])
  await expect.poll(shown).toEqual(["Received 23.00 XLM"])

  // An idle stream closes after 10 s
  const streamsBefore = effectStreams(horizon).length
  await expect.poll(() => effectStreams(horizon).length, { timeout: 20_000 }).toBeGreaterThan(streamsBefore)
  await page.waitForTimeout(2000)
  expect(await shown()).toHaveLength(1)
})
