// Exercise the same bridge and encrypted store used on mobile without a device or a real wallet.
import { beforeEach, expect, test } from "vitest"
import { Messages } from "~shared/ipc"
import { handleMessageEvent } from "./ipc"
import { initKeyStore } from "./storage"

let disk: Record<string, string>
let writes: { accept(): void; reject(error: any): void }[]
let responses: any[]
let store: any

const storage: any = {
  get(resolve: (data: string) => void, reject: (error: any) => void, key: string) {
    if (key in disk) resolve(disk[key])
    else reject(Error(`Key [${key}] not found.`))
  },
  set(resolve: (key: string) => void, reject: (error: any) => void, key: string, data: string) {
    expect(key).toBe("keys")
    writes.push({
      accept() {
        disk[key] = data
        resolve(key)
      },
      reject
    })
  }
}
const contentWindow: any = { postMessage: (response: any) => responses.push(response) }

const send = (message: any, ...args: any[]) =>
  handleMessageEvent(message, { callID: message, args } as any, contentWindow, storage, store)
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const reopen = (): Promise<any> => initKeyStore(storage)

beforeEach(async () => {
  disk = { keys: "{}" }
  writes = []
  responses = []
  store = await reopen()
})

async function saveFixture() {
  const save = send(Messages.SaveKey, "fixture", "password", { value: "fixture" }, { name: "original" })
  await tick()
  writes.shift()!.accept()
  await save
  responses = []
}

test("reports a saved key only after the native write succeeds", async () => {
  const save = send(Messages.SaveKey, "fixture", "password", { value: "fixture" }, { name: "original" })
  await tick()
  expect(responses).toHaveLength(0)
  expect(store.getKeyIDs()).toEqual([])

  writes.shift()!.accept()
  await save
  expect(responses).toHaveLength(1)
  expect(responses[0].error).toBeUndefined()
  expect((await reopen()).getPrivateKeyData("fixture", "password")).toEqual({ value: "fixture" })
})

test("keeps the previous data when a native write fails, then runs the next queued write", async () => {
  await saveFixture()

  const rename = send(Messages.SavePublicKeyData, "fixture", { name: "changed" })
  const remove = send(Messages.RemoveKey, "fixture")
  await tick()
  expect(writes).toHaveLength(1)
  expect(responses).toHaveLength(0)

  writes.shift()!.reject("write failed")
  await rename
  expect(responses.pop().error.message).toBe("write failed")
  expect(store.getPublicKeyData("fixture")).toEqual({ name: "original" })
  expect((await reopen()).getPublicKeyData("fixture")).toEqual({ name: "original" })

  await tick()
  expect(responses).toHaveLength(0)
  writes.shift()!.accept()
  await remove
  expect(responses).toHaveLength(1)
  expect(responses[0].error).toBeUndefined()
  expect((await reopen()).getKeyIDs()).toEqual([])
})
