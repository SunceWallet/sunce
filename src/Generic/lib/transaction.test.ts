import {
  Account,
  Asset,
  Claimant,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  TransactionBuilder
} from "@stellar/stellar-sdk"
import BigNumber from "big.js"
import { beforeEach, describe, expect, test, vi } from "vitest"
import errorTexts from "../../../i18n/locales/en/generic.json"
import { clearConfirmations, markChecked } from "./confirmed-accounts"
import { getErrorTranslation } from "./errors"
import {
  createPaymentOperation,
  createTransaction,
  isDustTransaction,
  isForeignClaimableBalance,
  requiresRemoteSignatures
} from "./transaction"

const { fetchAccountData, fetchTimebounds } = vi.hoisted(() => ({
  fetchAccountData: vi.fn(),
  fetchTimebounds: vi.fn()
}))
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

describe("another asset", () => {
  const issuer = Keypair.random().publicKey()
  const asset = new Asset("TEST", issuer)
  const line = { asset_code: "TEST", asset_issuer: issuer, is_authorized: true }
  const pool = { asset_type: "liquidity_pool_shares", is_authorized: true }

  test("can be sent to an authorized trustline", async () => {
    fetchAccountData.mockResolvedValue({ id: destination, balances: [pool, line] })
    expect(await create({ ...native, asset })).toMatchObject({ type: "payment", asset })
  })

  test("can be sent to its issuer", async () => {
    fetchAccountData.mockResolvedValue({ id: issuer, balances: [] })
    expect(await create({ ...native, asset, destination: issuer })).toMatchObject({ type: "payment", asset })
  })

  test.each([
    ["no trustline", []],
    ["a trustline to another issuer", [{ ...line, asset_issuer: destination }]],
    ["a trustline for another code", [{ ...line, asset_code: "TEST2" }]],
    ["an unauthorized trustline", [{ ...line, is_authorized: false }]]
  ])("cannot be sent to an account with %s", async (_, balances) => {
    fetchAccountData.mockResolvedValue({ id: destination, balances: [pool, ...balances] })
    const error = await create({ ...native, asset }).catch(thrown => thrown)
    expect(error).toMatchObject({ name: "AssetNotAcceptedError", assetCode: "TEST" })
    expect(getErrorTranslation(error, ((keys: string[]) => keys[0]) as any)).toBe(
      "generic.error.asset-not-accepted-error"
    )
    expect(errorTexts.error).toHaveProperty("asset-not-accepted-error")
  })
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

describe("requiresRemoteSignatures", () => {
  const [wallet, other, cosigner] = [Keypair.random(), Keypair.random(), Keypair.random()]
  const muxedOther = new MuxedAccount(new Account(other.publicKey(), "0"), "7").accountId()
  const payment = (source?: string) => Operation.payment({ amount: "1", asset: Asset.native(), destination, source })
  const createOther = Operation.createAccount({ destination: other.publicKey(), startingBalance: "5" })
  const setUpOther = Operation.setOptions({ masterWeight: 0, source: other.publicKey() })

  // Thresholds: low, medium, high
  const account = (keypair: Keypair, signers: [Keypair, number][], thresholds = [0, 0, 0]) => ({
    id: keypair.publicKey(),
    account_id: keypair.publicKey(),
    signers: signers.map(([signer, weight]) => ({ key: signer.publicKey(), weight })),
    thresholds: { low_threshold: thresholds[0], med_threshold: thresholds[1], high_threshold: thresholds[2] }
  })

  function check(accounts: ReturnType<typeof account>[], operations: any[], signers = [wallet], source = wallet) {
    fetchAccountData.mockImplementation(async (_: boolean, id: string) => accounts.find(({ id: key }) => key === id))
    const builder = new TransactionBuilder(new Account(source.publicKey(), "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET
    })
    operations.forEach(operation => builder.addOperation(operation))
    const transaction = builder.setTimeout(0).build()
    transaction.sign(...signers)
    return requiresRemoteSignatures(true, transaction, wallet.publicKey())
  }

  const single = account(wallet, [[wallet, 1]])
  const shared = account(
    other,
    [
      [wallet, 1],
      [cosigner, 1]
    ],
    [1, 2, 2]
  )

  test.each([
    ["one account and its only signer", [single], [payment()], [wallet], false],
    [
      "one account that needs a second signer",
      [
        account(
          wallet,
          [
            [wallet, 1],
            [cosigner, 1]
          ],
          [2, 2, 2]
        )
      ],
      [payment()],
      [wallet],
      true
    ],
    [
      "an account created and set up at once, signed by both",
      [single],
      [createOther, setUpOther],
      [other, wallet],
      false
    ],
    [
      "an account created and set up at once, without its own signature",
      [single],
      [createOther, setUpOther],
      [wallet],
      true
    ],
    [
      "two accounts with the same signer",
      [single, account(other, [[wallet, 1]])],
      [payment(other.publicKey())],
      [wallet],
      false
    ],
    ["two accounts, one needs a second signer", [single, shared], [payment(other.publicKey())], [wallet], true],
    [
      "two accounts, the second signer has signed",
      [single, shared],
      [payment(other.publicKey())],
      [wallet, cosigner],
      false
    ],
    [
      "a muxed address of an account that needs a second signer",
      [single, shared],
      [payment(muxedOther)],
      [wallet],
      true
    ],
    [
      "an operation that needs the low threshold only",
      [single, shared],
      [Operation.bumpSequence({ bumpTo: "1", source: other.publicKey() })],
      [wallet],
      false
    ]
  ])("%s", async (_, accounts, operations, signers, expected) => {
    expect(await check(accounts, operations, signers)).toBe(expected)
  })

  test("the source of the transaction needs the low threshold only if it has no operation", async () => {
    const source = account(
      wallet,
      [
        [wallet, 1],
        [cosigner, 1]
      ],
      [1, 2, 2]
    )
    const signed = account(other, [[wallet, 1]])
    expect(await check([source, signed], [payment(other.publicKey())])).toBe(false)
    expect(await check([source, signed], [payment(other.publicKey()), payment()])).toBe(true)
  })

  test("signatures of others do not count, whatever their hint says", async () => {
    expect(await check([single, shared], [payment(other.publicKey())], [wallet, Keypair.random()])).toBe(true)
  })

  test("the service gets nothing from a wallet that is no signer", async () => {
    expect(await check([account(wallet, [[cosigner, 1]])], [payment()])).toBe(false)
    expect(
      await check(
        [
          account(wallet, [
            [wallet, 0],
            [cosigner, 1]
          ])
        ],
        [payment()]
      )
    ).toBe(false)
  })

  test("a missing account that the transaction does not create is an error", async () => {
    await expect(check([single], [payment(other.publicKey())])).rejects.toThrow(other.publicKey())
  })
})

describe("isForeignClaimableBalance", () => {
  const [wallet, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()]
  const muxedWallet = new MuxedAccount(new Account(wallet, "0"), "42").accountId()
  const createBalance = (source?: string) =>
    Operation.createClaimableBalance({ source, asset: Asset.native(), amount: "1", claimants: [new Claimant(wallet)] })
  const claim = (source?: string) =>
    Operation.claimClaimableBalance({ source, balanceId: "00000000" + "ab".repeat(32) })
  const pay = () => Operation.payment({ destination: wallet, asset: Asset.native(), amount: "1" })

  test.each([
    ["created by another account", other, [createBalance()], true],
    ["claimed by another account", other, [claim()], true],
    ["both", other, [createBalance(), claim()], true],
    ["created by the account", wallet, [createBalance()], false],
    ["claimed by the account", wallet, [claim()], false],
    ["claimed by the account, as the source of the operation", other, [claim(wallet)], false],
    ["claimed by the account, as a muxed source", other, [claim(muxedWallet)], false],
    ["claimed by another account in an own transaction", wallet, [claim(other)], true],
    ["next to a payment", other, [createBalance(), pay()], false]
  ])("%s", (_, source, operations, expected) => {
    const builder = new TransactionBuilder(new Account(source, "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET
    })
    operations.forEach(operation => builder.addOperation(operation))
    expect(isForeignClaimableBalance(builder.setTimeout(0).build(), { accountID: wallet })).toBe(expected)
  })
})

describe("isDustTransaction", () => {
  const [wallet, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()]
  const token = new Asset("TOK", other)
  const amounts = (...changes: [Asset, string][]) =>
    changes.map(([asset, amount]) => ({ asset, balanceChange: BigNumber(amount), publicKeys: [] }))
  const build = (source: string, ...operations: ReturnType<typeof Operation.payment>[]) => {
    const builder = new TransactionBuilder(new Account(source, "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET
    })
    operations.forEach(operation => builder.addOperation(operation))
    return builder.setTimeout(0).build()
  }
  const swapToXLM = (sendAsset: Asset, recipient: string) =>
    Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount: "50",
      destination: recipient,
      destAsset: Asset.native(),
      destMin: "0.0000001",
      path: []
    })
  const account = { accountID: wallet }

  test("a tiny payment is dust", () => {
    const tx = build(other, Operation.payment({ destination: wallet, asset: Asset.native(), amount: "0.0001" }))
    expect(isDustTransaction(tx, account)).toBe(true)
    expect(isDustTransaction(tx, account, amounts([Asset.native(), "0.0001"]))).toBe(true)
  })

  test("a path payment with a tiny minimum is not, if more has arrived", () => {
    const tx = build(other, swapToXLM(token, wallet))
    expect(isDustTransaction(tx, account, amounts([Asset.native(), "500"]))).toBe(false)
    expect(isDustTransaction(tx, account, amounts([Asset.native(), "0.001"]))).toBe(true)
  })

  test("a swap that only gets a little XLM is not, whatever comes first", () => {
    const tx = build(wallet, swapToXLM(token, wallet))
    expect(isDustTransaction(tx, account, amounts([Asset.native(), "0.001"], [token, "-50"]))).toBe(false)
  })

  test("an own order that trades a little is not", () => {
    const tx = build(
      wallet,
      Operation.manageSellOffer({ selling: Asset.native(), buying: token, amount: "0.001", price: "1" })
    )
    expect(isDustTransaction(tx, account, amounts([Asset.native(), "-0.001"], [token, "0.001"]))).toBe(false)
  })
})
