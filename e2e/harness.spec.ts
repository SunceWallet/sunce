import { Page } from "@playwright/test"
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizon } from "./fake-horizon"
import { FakeServer } from "./fake-server"

const servers = {
  sdf: "https://horizon.stellar.org",
  stellarx: "https://horizon.stellarx.com",
  lobstr: "https://horizon.stellar.lobstr.co"
}
const stellarGuardKey = "GCVHEKSRASJBD6O2Z532LWH4N2ZLCBVDLLTLKSYCSMBLOYTNMEEGUARD"

/** A request from the page, so that it takes the same way as those of the app */
function request(page: Page, url: string, method = "GET") {
  return page.evaluate(
    async options => {
      try {
        const response = await fetch(options.url, { method: options.method, signal: AbortSignal.timeout(2000) })
        const date = Date.parse(response.headers.get("Date") || "")
        const latestLedger = response.headers.get("Latest-Ledger")
        return { status: response.status, body: await response.json(), date, latestLedger }
      } catch (error) {
        return { error: (error as Error).name }
      }
    },
    { url, method }
  )
}

function submit(page: Page, envelopeXdr: string, server = servers.sdf) {
  return request(page, `${server}/transactions?tx=${encodeURIComponent(envelopeXdr)}`, "POST")
}

async function createPayment(page: Page, from: Keypair, to: string, amount: string, sequenceOffset = 0) {
  const { body } = await request(page, `${servers.sdf}/accounts/${from.publicKey()}`)
  const source = new Account(from.publicKey(), String(BigInt(body.sequence) + BigInt(sequenceOffset)))
  const transaction = new TransactionBuilder(source, { fee: "100", networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.payment({ destination: to, amount, asset: Asset.native() }))
    .setTimeout(90)
    .build()
  transaction.sign(from)
  return { hash: transaction.hash().toString("hex"), xdr: transaction.toEnvelope().toXDR("base64") }
}

async function fillPayment(page: Page, destination: string, amount: string) {
  await page.getByRole("button", { name: "Alice" }).click()
  await page.getByRole("button", { name: "Send" }).click()
  await page.getByPlaceholder("GABCD").fill(destination)
  await page.getByRole("button", { name: "Select" }).click()
  await page.getByRole("option", { name: "XLM" }).click()
  await page.getByPlaceholder("Amount").fill(amount)
}

async function sendPayment(page: Page, destination: string, amount: string) {
  await fillPayment(page, destination, amount)
  await page.getByRole("button", { name: "Send now" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
}

const historyRequests = (horizon: FakeHorizon, accountID: string) =>
  horizon.requests.filter(({ path }) => path === `/accounts/${accountID}/transactions`)

const effectStreams = (horizon: FakeHorizon, accountID: string) =>
  horizon.requests.filter(({ path, stream }) => stream && path === `/accounts/${accountID}/effects`)

test.describe("app", () => {
  const alice = Keypair.random()
  const bob = Keypair.random()
  const accounts = [{ keypair: alice, name: "Alice" }]

  test("shows balance, history and the exact amount of a path payment", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "1200" })
    horizon.addPayments(alice.publicKey(), [{ amount: "11" }, { amount: "12", pathPayment: true }])

    const page = await startApp({ accounts })
    await expect(page.getByRole("button", { name: "Alice" })).toContainText("1,223 XLM")
    await page.getByRole("button", { name: "Alice" }).click()
    await expect(page.getByText("11.00")).toBeVisible()
    await expect(page.getByText("12.00")).toBeVisible()
  })

  test("a stream event updates the balance", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })

    const page = await startApp({ accounts })
    await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
    await page.getByRole("button", { name: "Alice" }).click()
    await expect.poll(() => effectStreams(horizon, alice.publicKey()).length).toBeGreaterThan(0)

    // Shows long before the check, which comes once a minute
    horizon.addPayments(alice.publicKey(), [{ amount: "23" }])
    await expect(page.getByText("123.00", { exact: true })).toBeVisible()
  })

  test("a payment sent in the app is submitted and applied", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addAccount({ id: bob.publicKey(), balance: "50" })

    const page = await startApp({ accounts })
    await fillPayment(page, bob.publicKey(), "7")
    await expect(page.getByText("Could not check")).toHaveCount(0)
    await page.getByRole("button", { name: "Send now" }).click()
    await page.getByRole("button", { name: "Confirm" }).click()

    await expect.poll(() => horizon.submitted.map(({ applied }) => applied)).toEqual([true])
    const { operations, source } = TransactionBuilder.fromXDR(horizon.submitted[0].envelopeXdr, Networks.PUBLIC) as any
    expect(source).toBe(alice.publicKey())
    expect(operations).toEqual([
      expect.objectContaining({ type: "payment", destination: bob.publicKey(), amount: "7.0000000" })
    ])
    const { body } = await request(page, `${servers.lobstr}/accounts/${bob.publicKey()}`)
    expect(body.balances[0].balance).toBe("57.0000000")
  })

  test("a payment can be sent without the directory of known accounts", async ({ horizon, services, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addAccount({ id: bob.publicKey(), balance: "50" })
    services.directoryDown = true

    const page = await startApp({ accounts })
    await fillPayment(page, bob.publicKey(), "7")
    // The directory also tells which addresses need a memo
    const note = page.getByText("Could not check if this address belongs to an exchange")
    await expect(note).toBeVisible()
    await page.getByPlaceholder("Description (optional)").fill("Hi")
    await expect(note).toHaveCount(0)

    await page.getByRole("button", { name: "Send now" }).click()
    await page.getByRole("button", { name: "Confirm" }).click()
    await expect.poll(() => horizon.submitted.filter(({ applied }) => applied)).toHaveLength(1)
  })

  test("a payment from a shared account goes to the multisig service", async ({ horizon, services, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100", signers: [bob.publicKey()] })
    horizon.addAccount({ id: bob.publicKey(), balance: "50" })

    const page = await startApp({ accounts })
    await sendPayment(page, bob.publicKey(), "7")

    await expect.poll(() => services.received).toHaveLength(1)
    expect(services.received[0]).toMatchObject({
      host: "v1.multisig.sunce.app",
      path: "/transactions",
      body: { pubkey: alice.publicKey() }
    })
    expect(horizon.submitted).toEqual([])
  })

  test("a payment protected by StellarGuard goes there", async ({ horizon, services, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100", signers: [stellarGuardKey] })
    horizon.addAccount({ id: bob.publicKey(), balance: "50" })

    const page = await startApp({ accounts })
    await sendPayment(page, bob.publicKey(), "7")

    await expect.poll(() => services.received).toHaveLength(1)
    expect(services.received[0]).toMatchObject({ host: "stellarguard.me", body: { xdr: expect.any(String) } })
    expect(horizon.submitted).toEqual([])
  })

  test("keepStorage keeps an account over a restart", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })

    await expect((await startApp({ accounts })).getByRole("button", { name: "Alice" })).toBeVisible()
    const restarted = await startApp({ keepStorage: true })
    await expect(restarted.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")

    const fresh = await startApp()
    await expect(fresh.getByRole("button", { name: "Add account" })).toBeVisible()
    await expect(fresh.getByRole("button", { name: "Alice" })).toHaveCount(0)
  })

  test("B1: a short history is not requested again and again", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addPayments(alice.publicKey(), ["1", "2", "3", "4", "5"].map(amount => ({ amount })))

    const page = await startApp({ accounts })
    await page.getByRole("button", { name: "Alice" }).click()
    await expect(page.getByText("5.00", { exact: true })).toBeVisible()
    await page.waitForTimeout(10_000)
    expect(historyRequests(horizon, alice.publicKey()).length).toBeLessThanOrEqual(2)
  })

  test("B2: one dead server does not hide the balance", async ({ horizon, startApp }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.setMode("sdf", "down")

    const page = await startApp({ accounts })
    await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  })

  test("first balance after a start @perf", async ({ horizon, startApp }, testInfo) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })

    const page = await startApp({ accounts })
    await page
      .getByRole("button", { name: "Alice" })
      .filter({ hasText: "100.00 XLM" })
      .waitFor()
    const duration = Math.round(await page.evaluate(() => performance.now()))
    testInfo.annotations.push({ type: "perf:first balance", description: String(duration) })
  })
})

test.describe("fake servers", () => {
  const alice = Keypair.random()
  const bob = Keypair.random()

  test.beforeEach(({ horizon }) => {
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.addAccount({ id: bob.publicKey(), balance: "100" })
  })

  test("modes: down, hang, status and up again", async ({ horizon, startApp }) => {
    const page = await startApp()
    const url = `${servers.sdf}/accounts/${alice.publicKey()}`
    expect(await request(page, url)).toMatchObject({ status: 200 })
    // The app makes requests of its own
    const isOwn = ({ path, server }: { path: string; server: string }) =>
      server === "sdf" && path === `/accounts/${alice.publicKey()}`
    const countRequests = () => horizon.requests.filter(isOwn).length

    const before = countRequests()
    horizon.setMode("sdf", "down")
    expect(await request(page, url)).toEqual({ error: "TypeError" })
    expect(countRequests()).toBe(before)
    expect(await request(page, url.replace(servers.sdf, servers.lobstr))).toMatchObject({ status: 200 })

    horizon.setMode("sdf", "hang")
    expect(await request(page, url)).toEqual({ error: "TimeoutError" })
    expect(countRequests()).toBe(before + 1)

    horizon.setMode("sdf", { status: 429 })
    expect(await request(page, url)).toMatchObject({ status: 429 })

    horizon.setMode("all", "up")
    expect(await request(page, url)).toMatchObject({ status: 200 })
  })

  test("a new server does not take the port of one that is down", async ({ pem }) => {
    const random = Math.random
    // The same pick for both servers
    Math.random = () => 0.5
    const servers = [1, 2].map(() => new FakeServer(pem, async () => undefined))
    try {
      await servers[0].start()
      servers[0].stop()
      await servers[1].start()
      await servers[0].start()
    } finally {
      Math.random = random
      servers.forEach(server => server.stop())
    }
  })

  test("lose-replies applies a transaction once", async ({ horizon, startApp }) => {
    const page = await startApp()
    const payment = await createPayment(page, alice, bob.publicKey(), "10")

    horizon.setMode("all", "lose-replies")
    expect(await submit(page, payment.xdr)).toEqual({ error: "TypeError" })
    horizon.setMode("all", "up")
    expect(await submit(page, payment.xdr, servers.lobstr)).toMatchObject({ status: 200, body: { hash: payment.hash } })

    expect(horizon.submitted).toMatchObject([
      { hash: payment.hash, server: "sdf", applied: true },
      { hash: payment.hash, server: "lobstr", applied: false }
    ])
    const { body } = await request(page, `${servers.sdf}/accounts/${bob.publicKey()}`)
    expect(body.balances[0].balance).toBe("110.0000000")
  })

  test("rejects a wrong sequence, a late, an unsigned and an unfunded transaction", async ({ horizon, startApp }) => {
    const page = await startApp()
    const codes = (transaction: string, operations?: string[]) => ({
      status: 400,
      body: { extras: { result_codes: { transaction, ...(operations && { operations }) } } }
    })

    const early = await createPayment(page, alice, bob.publicKey(), "1", 1)
    expect(await submit(page, early.xdr)).toMatchObject(codes("tx_bad_seq"))

    const unsigned = await createPayment(page, alice, bob.publicKey(), "1")
    const transaction = TransactionBuilder.fromXDR(unsigned.xdr, Networks.PUBLIC)
    transaction.signatures.length = 0
    expect(await submit(page, transaction.toEnvelope().toXDR("base64"))).toMatchObject(codes("tx_bad_auth"))

    // In the ledger, so it uses up its sequence number, and the same envelope gets the same answer
    const unfunded = await createPayment(page, alice, bob.publicKey(), "1000")
    expect(await submit(page, unfunded.xdr)).toMatchObject(codes("tx_failed", ["op_underfunded"]))
    expect(await submit(page, unfunded.xdr)).toMatchObject(codes("tx_failed", ["op_underfunded"]))
    expect(await request(page, `${servers.sdf}/transactions/${unfunded.hash}`)).toMatchObject({
      status: 200,
      body: { successful: false }
    })

    const late = await createPayment(page, alice, bob.publicKey(), "1")
    horizon.advanceTime(120)
    expect(await submit(page, late.xdr)).toMatchObject(codes("tx_too_late"))
    const { date } = await request(page, servers.sdf)
    expect(date! - Date.now()).toBeGreaterThan(110_000)

    expect(horizon.submitted.some(({ applied }) => applied)).toBe(false)
  })

  test("trades change both sides, but only the effects tell the owner of the order", async ({ horizon, startApp }) => {
    const page = await startApp()
    const bob = Keypair.random().publicKey()
    horizon.addAccount({ id: bob, balance: "100", offers: 2 })
    const [first, second] = horizon.mainnet.latest.accounts.get(bob)!.offers
    const token = { asset_type: "credit_alphanum4", asset_code: "TEST", asset_issuer: first.buying.split(":")[1] }
    const testAsset = new Asset(token.asset_code, token.asset_issuer)

    const read = async (path: string) => {
      const { body } = await request(page, `${servers.sdf}/accounts/${path}`)
      return body._embedded ? body._embedded.records : body
    }
    const balances = async (id: string) => (await read(id)).balances.map(({ balance }: any) => balance)
    const effects = async (id: string, hash: string) =>
      (await read(`${id}/effects?order=asc&limit=200`))
        .filter((effect: any) => effect.transaction_hash === hash)
        .map((effect: any) => [effect.type, effect.sold_amount || effect.amount, effect.bought_amount])
    const transactions = async (id: string) =>
      (await read(`${id}/transactions?order=desc&limit=200`)).map(({ hash }: any) => hash)

    // One transaction fills one order in part, and another one completely
    const fill = horizon.addTransaction({
      fills: [
        { owner: bob, offerID: first.id, amount: "0.4" },
        { owner: bob, offerID: second.id, amount: "1" }
      ]
    })
    expect(await balances(bob)).toEqual(["2.4000000", "98.6000000"])
    expect(await read(`${bob}/offers`)).toEqual([expect.objectContaining({ id: first.id, amount: "0.6000000" })])
    expect(await transactions(bob)).toEqual([])
    expect(await effects(bob, fill)).toEqual([
      ["trade", "0.4000000", "0.4000000"],
      ["trade", "1.0000000", "2.0000000"]
    ])
    expect((await read(`${bob}/effects?order=desc&limit=1`))[0]).toMatchObject({
      offer_id: second.id,
      sold_asset_type: "native",
      bought_asset_type: token.asset_type,
      bought_asset_code: token.asset_code,
      bought_asset_issuer: token.asset_issuer
    })

    // An own order that is filled at once, and only in part
    const id = alice.publicKey()
    horizon.addTransaction({ from: id, operations: [Operation.changeTrust({ asset: testAsset })] })
    horizon.addTransaction({ operations: [Operation.payment({ destination: id, asset: testAsset, amount: "10" })] })
    const order = horizon.addTransaction({
      from: id,
      operations: [Operation.manageSellOffer({ selling: testAsset, buying: Asset.native(), amount: "3", price: "1" })],
      fills: [{ owner: bob, offerID: first.id, amount: "0.5" }]
    })
    expect(await effects(id, order)).toEqual([["trade", "0.5000000", "0.5000000"]])
    expect(await read(`${id}/offers`)).toEqual([expect.objectContaining({ amount: "2.5000000" })])
    // Without the fees of two transactions
    expect(await balances(id)).toEqual(["9.5000000", "100.4999800"])
    expect(await transactions(id)).toContain(order)

    // A payment to the owner of the order that it goes through. The sender has the trade next to the payment
    const payment = horizon.addTransaction({
      from: id,
      operations: [
        Operation.pathPaymentStrictSend({
          sendAsset: testAsset,
          sendAmount: "0.1",
          destination: bob,
          destAsset: Asset.native(),
          destMin: "0.1",
          path: []
        })
      ],
      fills: [{ owner: bob, offerID: first.id, amount: "0.1" }]
    })
    expect(await transactions(bob)).toEqual([payment])
    expect(await effects(bob, payment)).toEqual([
      ["account_credited", "0.1000000", undefined],
      ["trade", "0.1000000", "0.1000000"]
    ])
    expect(await effects(id, payment)).toEqual([
      ["account_debited", "0.1000000", undefined],
      ["trade", "0.1000000", "0.1000000"]
    ])
    expect(await balances(bob)).toEqual(["3.0000000", "98.1000000"])
    expect(await read(`${bob}/offers`)).toEqual([])
  })

  test("a server with short history answers as in spec 3.2", async ({ horizon, startApp }) => {
    const page = await startApp()
    const hashes = horizon.addPayments(alice.publicKey(), ["1", "2", "3", "4"].map(amount => ({ amount })))
    horizon.setElderLedger("lobstr", horizon.ledgerOf(hashes[2]))

    const history = async (server: string, order: "asc" | "desc", cursor: string) => {
      const query = new URLSearchParams({ order, cursor })
      const { status, body } = await request(page, `${server}/accounts/${alice.publicKey()}/transactions?${query}`)
      return { status, hashes: body._embedded?.records.map((record: any) => record.hash) }
    }
    const tokens: string[] = await Promise.all(
      hashes.map(async hash => (await request(page, `${servers.sdf}/transactions/${hash}`)).body.paging_token)
    )

    // Newer than an early cursor: skips what it does not have
    expect(await history(servers.lobstr, "asc", tokens[0])).toEqual({ status: 200, hashes: hashes.slice(2) })
    expect(await history(servers.sdf, "asc", tokens[0])).toEqual({ status: 200, hashes: hashes.slice(1) })
    // Older than an early cursor
    expect(await history(servers.lobstr, "desc", tokens[1])).toEqual({ status: 410 })
    expect(await history(servers.sdf, "desc", tokens[1])).toEqual({ status: 200, hashes: [hashes[0]] })
    // Older than its own oldest record: an empty page, as if history ended there
    expect(await history(servers.lobstr, "desc", tokens[2])).toEqual({ status: 200, hashes: [] })
    expect(await history(servers.sdf, "desc", tokens[2])).toEqual({ status: 200, hashes: [hashes[1], hashes[0]] })

    const { body } = await request(page, servers.lobstr)
    expect(body.history_elder_ledger).toBe(horizon.ledgerOf(hashes[2]))
  })

  test("a server that is behind does not know the latest ledger", async ({ horizon, startApp }) => {
    const page = await startApp()
    // Far enough that the ledgers closing during the test do not make up for it
    horizon.advanceTime(500)
    const [hash] = horizon.addPayments(alice.publicKey(), [{ amount: "5" }])
    horizon.setLag("stellarx", 50)

    const balanceOn = async (server: string) => {
      const { body, latestLedger } = await request(page, `${server}/accounts/${alice.publicKey()}`)
      return { balance: body.balances[0].balance, isBehind: Number(latestLedger) < horizon.ledgerOf(hash) }
    }
    expect(await balanceOn(servers.sdf)).toEqual({ balance: "105.0000000", isBehind: false })
    expect(await balanceOn(servers.stellarx)).toEqual({ balance: "100.0000000", isBehind: true })
    expect(await request(page, `${servers.stellarx}/transactions/${hash}`)).toMatchObject({ status: 404 })

    horizon.setLag("stellarx", 0)
    expect(await balanceOn(servers.stellarx)).toEqual({ balance: "105.0000000", isBehind: false })
  })

  test("testnet is separate, and no other host can be reached", async ({ horizon, startApp }) => {
    const testnetAccount = Keypair.random().publicKey()
    horizon.addAccount({ id: testnetAccount, balance: "9", testnet: true })
    const page = await startApp()

    const testnet = "https://horizon-testnet.stellar.org"
    expect(await request(page, `${testnet}/accounts/${testnetAccount}`)).toMatchObject({ status: 200 })
    expect(await request(page, `${testnet}/accounts/${alice.publicKey()}`)).toMatchObject({ status: 404 })
    expect(await request(page, `${servers.sdf}/accounts/${testnetAccount}`)).toMatchObject({ status: 404 })
    expect(await request(page, "https://example.com")).toEqual({ error: "TypeError" })
  })
})
