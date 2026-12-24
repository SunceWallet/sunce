import { Asset, Keypair, MuxedAccount, Operation } from "@stellar/stellar-sdk"
import { beforeEach, expect, test, vi } from "vitest"
import { createPaymentOperation } from "./transaction"

const fetchAccountData = vi.hoisted(() => vi.fn())
vi.mock("~Workers/worker-controller", () => ({ workers: Promise.resolve({ netWorker: { fetchAccountData } }) }))

const destination = Keypair.random().publicKey()
const native = { amount: "5.0000000", asset: Asset.native(), destination, testnet: true }

async function create(options: Parameters<typeof createPaymentOperation>[0]) {
  return Operation.fromXDRObject((await createPaymentOperation(options)) as any)
}

beforeEach(() => {
  // Not returned, as Vitest would call the mock after the test
  fetchAccountData.mockReset()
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
