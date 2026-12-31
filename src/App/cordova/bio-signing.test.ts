// Exercises the bridge, both key stores and the queue with a fake plugin that behaves like the source of the real one.
import { createStore } from "key-store"
import { Account, Asset, Keypair, Networks, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Messages } from "~shared/ipc"
import { bioAuthenticate, isBiometricAuthAvailable } from "./bio-auth"
import { handleMessageEvent } from "./ipc"
import { initKeyStore } from "./storage"

const alice = Keypair.random()
const bob = Keypair.random()
const texts = { title: "Sign as Alice", cancel: "Abbrechen" }

let disk: Record<string, string>
let failingKey: string | undefined
let store: any

const storage: any = {
  get(resolve: (data: string) => void, reject: (error: any) => void, key: string) {
    // Not at once, like the real one. An error in the callback would be lost otherwise
    setImmediate(() => (key in disk ? resolve(disk[key]) : reject(Error(`Key [${key}] not found.`))))
  },
  set(resolve: () => void, reject: (error: any) => void, key: string, data: string) {
    if (key === failingKey) return reject("write failed")
    disk[key] = data
    resolve()
  }
}

/** What the phone keeps for the app */
let secret: string | undefined
/** Of the next calls, instead of a passed check */
let answers: ({ code: number } | string)[]
let calls: { method: string; options: any }[]

function stubPhone(platform: "Android" | "iOS") {
  // Android has one callback for all calls, so a second call takes the answer of the first
  let callback: { resolve(result: any): void; reject(error: any): void }

  const fake = (method: string, pass: (options: any) => any) => (options: any, resolve: any, reject: any) => {
    calls.push({ method, options })
    callback = { resolve, reject }
    setImmediate(() => {
      const answer = answers.shift()
      if (typeof answer === "object") callback.reject(answer)
      else if (answer) callback.resolve(answer)
      else pass(options)
    })
  }
  const show = fake("show", () => callback.resolve("biometric_success"))
  vi.stubGlobal("device", { platform })
  vi.stubGlobal("Fingerprint", {
    isAvailable: (resolve: any, reject: any) =>
      fake("isAvailable", () => callback.resolve("biometric"))(undefined, resolve, reject),
    show,
    registerBiometricSecret: fake("register", options => {
      secret = options.secret
      callback.resolve("biometric_success")
    }),
    loadBiometricSecret: fake("load", () => (secret ? callback.resolve(secret) : callback.reject({ code: -113 })))
  })
}

async function send(message: any, ...args: any[]) {
  let response: any
  const contentWindow: any = { postMessage: (data: any) => (response = data) }
  await handleMessageEvent(message, { callID: 1, args } as any, contentWindow, storage, store)
  if (response.error) throw response.error
  return response.result
}

const publicData = (keypair: Keypair, password = true) => ({
  name: "Account",
  password,
  publicKey: keypair.publicKey(),
  testnet: false
})

const enable = (id: string, password = "password") => send(Messages.EnableBiometricSigning, id, password, texts)
const disable = (id: string) => send(Messages.DisableBiometricSigning, id)
const isOn = async (id: string) => (await send(Messages.GetPublicKeyData, id)).biometricSigning

function buildTransaction(source: Keypair) {
  const payment = Operation.payment({ amount: "1", asset: Asset.native(), destination: bob.publicKey() })
  return new TransactionBuilder(new Account(source.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.PUBLIC })
    .addOperation(payment)
    .setTimeout(60)
    .build()
}

async function sign(id: string, keypair: Keypair) {
  const transaction = buildTransaction(keypair)
  const signedXDR = await send(Messages.SignWithBiometrics, id, transaction.toEnvelope().toXDR("base64"), texts)
  const signed = new Transaction(signedXDR, Networks.PUBLIC)
  expect(signed.hash()).toEqual(transaction.hash())
  expect(signed.signatures).toHaveLength(1)
  expect(keypair.verify(transaction.hash(), signed.signatures[0].signature())).toBe(true)
}

beforeEach(async () => {
  disk = {}
  failingKey = undefined
  secret = undefined
  answers = []
  calls = []
  stubPhone("Android")

  // A single iteration, as the 250000 of the app take a while
  const save = (keys: any) => storage.set(() => undefined, undefined, "keys", JSON.stringify(keys))
  await createStore<PrivateKeyData, PublicKeyData>(save, {}, { iterations: 1 }).saveKeys([
    { keyID: "1", password: "password", privateData: { privateKey: alice.secret() }, publicData: publicData(alice) },
    { keyID: "2", password: "password", privateData: { privateKey: bob.secret() }, publicData: publicData(bob) }
  ])
  store = await initKeyStore(storage)
})

afterEach(() => vi.unstubAllGlobals())

test.each(["Android", "iOS"] as const)("signs after it was turned on, on %s", async platform => {
  stubPhone(platform)
  expect(await isOn("1")).toBe(false)
  await enable("1")
  expect(await isOn("1")).toBe(true)
  expect(await isOn("2")).toBe(false)
  // iOS stores without a check, so it has to load once
  expect(calls.map(({ method }) => method)).toEqual(platform === "iOS" ? ["register", "load"] : ["register"])

  store = await initKeyStore(storage)
  await sign("1", alice)
})

test("does not open a prompt or save anything if the password is wrong", async () => {
  await expect(enable("1", "wrong")).rejects.toMatchObject({ name: "WrongPasswordError" })
  expect(calls).toEqual([])
  expect(disk["biometric-keys"]).toBeUndefined()
})

test("shares the sealing key between accounts", async () => {
  await enable("1")
  const sealingKey = secret
  await enable("2")
  expect(secret).toBe(sealingKey)
  await sign("1", alice)
  await sign("2", bob)
})

const canceled = "BiometricCanceledError"
const reset = "BiometricResetError"
const failed = "BiometricFailedError"

test.each([
  ["Android", -108, canceled],
  ["Android", -109, canceled],
  ["Android", 3, canceled],
  ["Android", -113, reset],
  ["Android", -100, reset],
  ["Android", -106, reset],
  ["Android", -111, failed],
  ["Android", -102, failed],
  ["iOS", -108, canceled],
  ["iOS", 3, failed],
  ["iOS", -113, reset],
  ["iOS", -100, failed],
  ["iOS", -106, failed],
  ["iOS", -102, failed]
] as const)("on %s, takes %i for a %s when loading the key", async (platform, code, name) => {
  stubPhone(platform)
  await enable("1")
  answers = [{ code }]
  await expect(sign("1", alice)).rejects.toMatchObject({ name })
  expect(await isOn("1")).toBe(name !== reset)

  if (name === reset) {
    // The next attempt does not even ask, and turning it on repairs it
    calls = []
    await expect(sign("1", alice)).rejects.toMatchObject({ name })
    expect(calls).toEqual([])
    await enable("1")
  }
  await sign("1", alice)
})

test.each([
  [-108, canceled],
  [-100, failed],
  [-106, failed]
])("takes %i for a %s when storing the key, and stays off", async (code, name) => {
  answers = [{ code }]
  await expect(enable("1")).rejects.toMatchObject({ name })
  expect(await isOn("1")).toBe(false)
})

test("never uses anything else as the sealing key", async () => {
  await enable("1")
  answers = ["biometric_success", "biometric_success"]
  await expect(sign("1", alice)).rejects.toMatchObject({ name: failed })
  await expect(enable("2")).rejects.toMatchObject({ name: failed })
  expect(await isOn("2")).toBe(false)
  await sign("1", alice)
})

test("keeps the other accounts if turning on another one fails during a lockout", async () => {
  await enable("1")
  answers = [{ code: -111 }]
  await expect(enable("2")).rejects.toMatchObject({ name: failed })
  await sign("1", alice)
})

test("resets each account on its own", async () => {
  await enable("1")
  await enable("2")
  secret = undefined
  await expect(sign("1", alice)).rejects.toMatchObject({ name: reset })
  await enable("1")
  expect(await isOn("2")).toBe(true)
  await expect(sign("2", bob)).rejects.toMatchObject({ name: reset })
  expect(await isOn("2")).toBe(false)
  await sign("1", alice)
})

test.each([undefined, "", "{ broken", "null"])("starts if the sealed copies are %j", async data => {
  if (data !== undefined) disk["biometric-keys"] = data
  store = await initKeyStore(storage)
  expect(await send(Messages.GetKeyIDs)).toEqual(["1", "2"])
  await enable("1")
  await sign("1", alice)
})

test("does not sign with the key of a deleted account whose ID is used again", async () => {
  await enable("1")
  const leftOver = disk["biometric-keys"]
  const replaceAccount = async () => {
    await send(Messages.RemoveKey, "1")
    await send(Messages.SaveKey, "1", "new", { privateKey: bob.secret() }, publicData(bob))
  }
  await replaceAccount()
  expect(await isOn("1")).toBe(false)
  await expect(sign("1", bob)).rejects.toMatchObject({ name: reset })

  // Even if an older version of the app deleted the account, which does not know the copies
  disk["biometric-keys"] = leftOver
  store = await initKeyStore(storage)
  await expect(sign("1", bob)).rejects.toMatchObject({ name: reset })
  expect(await isOn("1")).toBe(false)
})

test("stays on when the password changes, and not when it is removed", async () => {
  await enable("1")
  const save = (password: string) =>
    send(Messages.SaveKey, "1", password, { privateKey: alice.secret() }, publicData(alice, Boolean(password)))
  await save("changed")
  await sign("1", alice)
  await save("")
  expect(await isOn("1")).toBe(false)
  expect(disk["biometric-keys"]).toBe("{}")
})

test("stays off when the account is renamed", async () => {
  await enable("1")
  const data = await send(Messages.GetPublicKeyData, "1")
  await disable("1")
  await send(Messages.SavePublicKeyData, "1", { ...data, name: "Renamed" })
  expect(await send(Messages.GetPublicKeyData, "1")).toMatchObject({ biometricSigning: false, name: "Renamed" })
})

test("leaves accounts alone that never had it on", async () => {
  await disable("1")
  await send(Messages.SaveKey, "1", "", { privateKey: alice.secret() }, publicData(alice, false))
  await send(Messages.RemoveKey, "1")
  expect(await send(Messages.GetKeyIDs)).toEqual(["2"])
})

test("keeps the account and its password if the sealed copy cannot be deleted", async () => {
  await enable("1")
  failingKey = "biometric-keys"
  const removePassword = send(Messages.SaveKey, "1", "", { privateKey: alice.secret() }, publicData(alice, false))
  await expect(removePassword).rejects.toMatchObject({ message: "write failed" })
  await expect(send(Messages.RemoveKey, "1")).rejects.toMatchObject({ message: "write failed" })
  expect(await send(Messages.GetPrivateKeyData, "1", "password")).toEqual({ privateKey: alice.secret() })
  await sign("1", alice)
})

test("calls the plugin one after the other", async () => {
  await enable("1")
  answers = [{ code: -108 }]
  const results = await Promise.allSettled([sign("1", alice), isBiometricAuthAvailable(), sign("1", alice)])
  expect(results).toMatchObject([
    { status: "rejected", reason: { name: canceled } },
    { status: "fulfilled", value: { available: true, enrolled: true } },
    { status: "fulfilled" }
  ])
})

// A missing option goes unnoticed in normal use, but would let the PIN of the phone sign, or lock users out of the app
test.each([
  ["Android", { title: texts.title, cancelButtonTitle: texts.cancel }, { title: "Unlock Sunce", disableBackup: false }],
  ["iOS", { description: texts.title }, { title: "Unlock Sunce", description: "Unlock your Sunce Wallet" }]
] as const)("passes all options on %s", async (platform, signOptions, lockOptions) => {
  stubPhone(platform)
  await enable("1")
  await sign("1", alice)
  await bioAuthenticate()

  const secretOptions = { ...signOptions, disableBackup: true, invalidateOnEnrollment: true }
  expect(calls[0]).toStrictEqual({ method: "register", options: { ...secretOptions, secret } })
  for (const { options } of calls.slice(1, -1)) expect(options).toStrictEqual(secretOptions)
  expect(calls[calls.length - 1]).toStrictEqual({ method: "show", options: lockOptions })
})
