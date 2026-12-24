import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]

/** The first stream on this path which another server got after `since` */
const nextStream = (horizon: FakeHorizonServers, path: string, since: number) =>
  horizon.requests.slice(since).find(request => request.stream && request.path === path && request.server !== "sdf")

for (const mode of ["down", "hang"] as const) {
  test(`account updates go on when the server of the stream is: ${mode}`, async ({ horizon, startApp }) => {
    const effects = `/accounts/${alice.publicKey()}/effects`
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addPayments(alice.publicKey(), [{ amount: "1" }])

    const page = await startApp({ accounts })
    await page.getByRole("button", { name: "Alice" }).click()
    const expectBalance = (balance: string) => expect(page.getByText(balance, { exact: true })).toBeVisible()
    await expectBalance("101.00")
    await expect
      .poll(() => horizon.requests.some(({ path, server, stream }) => stream && server === "sdf" && path === effects))
      .toBe(true)

    // Seen in the stream, so it moves the cursor
    horizon.addPayments(alice.publicKey(), [{ amount: "2" }])
    await expectBalance("103.00")
    const cursor = horizon.mainnet.effects.filter(({ account }) => account === alice.publicKey()).slice(-1)[0]
      .paging_token

    const before = horizon.requests.length
    horizon.setMode("sdf", mode)
    horizon.addPayments(alice.publicKey(), [{ amount: "4" }])
    // A server that hangs is noticed only after the stream was silent for 15 s, and two attempts of 5 s
    const timeout = mode === "down" ? 15_000 : 40_000
    test.setTimeout(timeout + 30_000)
    await expect.poll(() => nextStream(horizon, effects, before)?.query.get("cursor"), { timeout }).toBe(cursor)
    await expectBalance("107.00")

    horizon.addPayments(alice.publicKey(), [{ amount: "8" }])
    await expectBalance("115.00")
  })
}

test("the order book goes on when the server of the stream is down", async ({ horizon, startApp }) => {
  const bob = Keypair.random()
  // One offer each, of 1 XLM for 1 TEST
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  horizon.addAccount({ id: bob.publicKey(), balance: "100", offers: 1 })
  const state = () => horizon.mainnet.latest.accounts.get(bob.publicKey())!
  const [code, issuer] = Object.keys(state().balances)
    .find(asset => asset !== "native")!
    .split(":")

  const page = await startApp({ accounts })
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  await page.evaluate(asset => void (window.location.hash = `/account/1/trade/sell/${asset}`), `${issuer}:${code}`)
  await page.getByText("Advanced").click()
  const price = page.getByRole("region").getByRole("textbox")
  await expect(price).toHaveValue("1.00")
  const isFirstStream = ({ path, server, stream }: typeof horizon.requests[0]) =>
    stream && server === "sdf" && path === "/order_book"
  await expect.poll(() => horizon.requests.some(isFirstStream)).toBe(true)

  const before = horizon.requests.length
  horizon.setMode("sdf", "down")
  await expect.poll(() => Boolean(nextStream(horizon, "/order_book", before)), { timeout: 15_000 }).toBe(true)

  // He pays more: 1 XLM for 0.5 TEST
  const offer = new TransactionBuilder(new Account(bob.publicKey(), String(state().sequence)), {
    fee: "100",
    networkPassphrase: Networks.PUBLIC
  })
    .addOperation(
      Operation.manageSellOffer({
        amount: "10",
        buying: new Asset(code, issuer),
        price: "0.5",
        selling: Asset.native()
      })
    )
    .setTimeout(0)
    .build()
  offer.sign(bob)
  expect(horizon.mainnet.submit(offer.toEnvelope().toXDR("base64")).applied).toBe(true)
  await expect(price).toHaveValue("2.00")
})
