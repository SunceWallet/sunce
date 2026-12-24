import { Asset, Keypair, MuxedAccount, Operation } from "@stellar/stellar-sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"
import errorTexts from "../../../i18n/locales/en/generic.json"
import { clearConfirmations, markChecked } from "./confirmed-accounts"
import { createPaymentOperation, createTransaction } from "./transaction"

const { fetchAccountData, fetchTimebounds } = vi.hoisted(() => ({ fetchAccountData: vi.fn(), fetchTimebounds: vi.fn() }))
vi.mock("~Workers/worker-controller", () => ({
  workers: Promise.resolve({ netWorker: { fetchAccountData, fetchTimebounds } })
}))

const destination = Keypair.random().publicKey()
const native = { amount: "5.0000000", asset: Asset.native(), destination, testnet: true }

async function create(options: Parameters<typeof createPaymentOperation>[0]) {
  return Operation.fromXDRObject((await createPaymentOperation(options)) as any)
}

beforeEach(() => {
  // Not returned, as Vitest would call the mock after the test
  fetchAccountData.mockReset()
  fetchTimebounds.mockReset()
})

test("pays an existing account", async () => {
  fetchAccountData.mockResolvedValue({ id: destination })
  expect(await create(native)).toMatchObject({ type: "payment", amount: "5.0000000", destination })
  expect(fetchAccountData.mock.calls[0].slice(0, 2)).toEqual([true, destination])
})

// Some servers answer with an empty object instead of a 404
test.each([[null], [{}]])("creates a missing account (%j)", async account => {
  fetchAccountData.mockResolvedValue(account)
  expect(await create(native)).toMatchObject({ type: "createAccount", startingBalance: "5.0000000", destination })
})

test("looks up the account behind a muxed address, and pays the muxed one", async () => {
  const muxed = new MuxedAccount({ accountId: () => destination } as any, "7").accountId()
  fetchAccountData.mockResolvedValue({ id: destination })
  expect(await create({ ...native, destination: muxed })).toMatchObject({ type: "payment", destination: muxed })
  expect(fetchAccountData.mock.calls[0][1]).toBe(destination)
})

test("a missing account cannot get another asset", async () => {
  fetchAccountData.mockResolvedValue(null)
  const asset = new Asset("TEST", Keypair.random().publicKey())
  await expect(create({ ...native, asset })).rejects.toMatchObject({ name: "NonExistentDestinationError" })
})

test("a failed request is not taken for a missing account", async () => {
  fetchAccountData.mockRejectedValue(Error("No server answered"))
  await expect(create(native)).rejects.toThrow("No server answered")
})

describe("createTransaction", () => {
  const accountID = Keypair.random().publicKey()
  const walletAccount = { accountID, publicKey: accountID, testnet: true } as any
  const operation = Operation.bumpSequence({ bumpTo: "1" })
  const now = 1_800_000_000

  beforeEach(() => {
    clearConfirmations()
    fetchTimebounds.mockImplementation(async (_: boolean, timeout: number) => ({ minTime: 0, maxTime: now + timeout }))
  })

  test("rejects an unconfirmed account before any request, with a translated error", async () => {
    markChecked(true, accountID, Date.now() - 2 * 60_000)
    // The other network does not count
    markChecked(false, accountID, Date.now())
    await expect(createTransaction([operation], { walletAccount })).rejects.toMatchObject({
      name: "UnconfirmedAccountError"
    })
    expect(fetchAccountData).not.toHaveBeenCalled()
    expect(fetchTimebounds).not.toHaveBeenCalled()
    expect(errorTexts.error["unconfirmed-account-error"]).toBeTruthy()
  })

  test.each([
    [1, 90],
    [2, 30 * 24 * 60 * 60]
  ])("with %d signers according to the server, it expires after %d s", async (count, seconds) => {
    markChecked(true, accountID, Date.now())
    fetchAccountData.mockResolvedValue({ id: accountID, sequence: "41", signers: Array(count).fill({}) })
    const transaction = await createTransaction([operation], { walletAccount })
    expect(transaction.timeBounds).toEqual({ minTime: "0", maxTime: String(now + seconds) })
    expect(transaction.sequence).toBe("42")
  })
})
