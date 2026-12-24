import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder
} from "@stellar/stellar-sdk"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { PendingSubmission } from "~Transaction/lib/submission-outcome"

type Answer = { status: number; body?: any } | "network error" | "hang"
interface FakeServer {
  elder: number
  closedAt: number
  sequence?: string
  transaction?: { successful: boolean }
  /** Used up one by one, except the last */
  submissions: Answer[]
  broken?: Answer
}

const source = Keypair.random()
const issuer = Keypair.random().publicKey()
const expiresAt = 1_800_000_000
const transaction = new TransactionBuilder(new Account(source.publicKey(), "41"), {
  fee: "100",
  networkPassphrase: Networks.PUBLIC,
  timebounds: { minTime: 0, maxTime: expiresAt }
})
  .addOperation(Operation.changeTrust({ asset: new Asset("TEST", issuer) }))
  .build()
transaction.sign(source)
const envelopeXdr = transaction.toEnvelope().toXDR("base64")

const entry: PendingSubmission = {
  hash: transaction.hash().toString("hex"),
  envelopeXdr,
  accountID: source.publicKey(),
  testnet: false,
  sourceAccount: source.publicKey(),
  sequence: transaction.sequence,
  expiresAt,
  ledger: 1000,
  submittedAt: 0
}

const accepted = { status: 200, body: { successful: true } }
const rejected = (code: string, operations?: string[]) => ({
  status: 400,
  body: { extras: { result_codes: { transaction: code, operations } } }
})

let servers: Record<"one" | "two", FakeServer>
let requests: { server: string; path: string; envelope?: string | null }[]
let submission: typeof import("./submission")
let client: typeof import("../lib/horizon-client").horizonClient

async function fakeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const { host, pathname } = new URL(url)
  const name = host.split(".")[0] as keyof typeof servers
  const server = servers[name]
  const isSubmission = init.method === "POST"
  requests.push({
    server: name,
    path: pathname,
    envelope: isSubmission ? new URLSearchParams(String(init.body)).get("tx") : undefined
  })

  const read = (): Answer => {
    if (pathname === "/") {
      return {
        status: 200,
        body: {
          history_elder_ledger: server.elder,
          history_latest_ledger: 2000,
          history_latest_ledger_closed_at: new Date(server.closedAt * 1000).toISOString()
        }
      }
    }
    const body = pathname.startsWith("/accounts/")
      ? server.sequence && { sequence: server.sequence }
      : server.transaction
    return body ? { status: 200, body } : { status: 404, body: {} }
  }
  const submit = () => (server.submissions.length > 1 ? server.submissions.shift()! : server.submissions[0])
  const answer = server.broken || (isSubmission ? submit() : read())

  if (answer === "hang") {
    return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(Error("Aborted"))))
  }
  if (answer === "network error") throw TypeError("Failed to fetch")
  return Response.json(answer.body || {}, { status: answer.status })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.stubGlobal("fetch", fakeFetch)
  requests = []
  const server = { elder: 1, closedAt: expiresAt - 60, sequence: "41" }
  servers = { one: { ...server, submissions: [accepted] }, two: { ...server, submissions: [accepted] } }
  submission = await import("./submission")
  client = (await import("../lib/horizon-client")).horizonClient
  client.configure({ mainnet: ["https://one.test", "https://two.test"], testnet: [] })
})
afterEach(() => {
  // Whatever happened, only this one was ever sent
  const sent = requests.flatMap(({ envelope }) => (envelope === undefined ? [] : [envelope]))
  expect(sent.filter(envelope => envelope !== envelopeXdr)).toEqual([])
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const asked = () => requests.map(({ server }) => server)
const predictions = async () => {
  const { accountDataUpdates } = await import("./optimistic-updates/index")
  return accountDataUpdates.getUpdates(false, source.publicKey()).length
}

describe("submitEnvelope", () => {
  const submit = () => submission.submitEnvelope(false, envelopeXdr)

  test("success, with predicted updates", async () => {
    expect(await submit()).toEqual({ type: "succeeded" })
    expect(asked()).toEqual(["one"])
    expect(await predictions()).toBe(1)
  })

  test.each(["tx_bad_seq", "tx_too_late", "tx_insufficient_fee"])("a first rejection is final: %s", async code => {
    servers.one.submissions = [rejected(code)]
    expect(await submit()).toEqual({ type: "failed", response: { status: 400, data: rejected(code).body } })
    expect(asked()).toEqual(["one"])
    expect(await predictions()).toBe(0)
  })

  test("504 is open", async () => {
    servers.one.submissions = [{ status: 504 }]
    expect(await submit()).toEqual({ type: "open" })
    expect(asked()).toEqual(["one"])
  })

  test("no answer within 60 s is open", async () => {
    servers.one.submissions = ["hang"]
    const settled = vi.fn()
    const result = submit()
    result.then(settled)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toEqual({ type: "open" })
  })

  test.each<Answer>(["network error", { status: 500 }, { status: 502 }])("goes to the next server after %j", async answer => {
    servers.one.submissions = [answer]
    expect(await submit()).toEqual({ type: "succeeded" })
    expect(asked()).toEqual(["one", "two"])
  })

  test.each(["tx_bad_seq", "tx_too_late", "tx_no_source_account", "tx_insufficient_fee"])(
    "%s after a network error is open",
    async code => {
      servers.one.submissions = ["network error"]
      servers.two.submissions = [rejected(code)]
      expect(await submit()).toEqual({ type: "open" })
    }
  )

  test("a failure in the ledger is final, also after a network error", async () => {
    servers.one.submissions = ["network error"]
    servers.two.submissions = [rejected("tx_failed", ["op_low_reserve"])]
    expect(await submit()).toMatchObject({ type: "failed" })
  })

  test("a rejection is final after a 429, as that server did not accept it", async () => {
    servers.one.submissions = [{ status: 429 }]
    servers.two.submissions = [rejected("tx_bad_seq")]
    expect(await submit()).toMatchObject({ type: "failed" })
  })

  test("is open if no server can be reached", async () => {
    servers.one.submissions = servers.two.submissions = ["network error"]
    expect(await submit()).toEqual({ type: "open" })
    expect(asked()).toEqual(["one", "two"])
  })

  test("is open if the answer cannot be read", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 403 }))
    expect(await submit()).toEqual({ type: "open" })
  })
})

describe("checkSubmission", () => {
  const check = (more: Partial<PendingSubmission> = {}) => submission.checkSubmission({ ...entry, ...more })
  /** Without the first question for the oldest ledger, which is remembered for an hour */
  const round = () => requests.slice(1).map(({ path }) => path)
  const lookups = ["/", `/accounts/${source.publicKey()}`, `/transactions/${entry.hash}`]

  test("found and successful, asking for ledger time and account before the hash", async () => {
    servers.one = { ...servers.one, sequence: "42", transaction: { successful: true } }
    expect(await check()).toEqual({ type: "succeeded" })
    expect(round()).toEqual(lookups)
    expect(new Set(asked())).toEqual(new Set(["one"]))
    expect(await predictions()).toBe(1)
  })

  test("found but failed, with the reason", async () => {
    const reason = rejected("tx_failed", ["op_low_reserve"])
    servers.one = { ...servers.one, transaction: { successful: false }, submissions: [reason] }
    expect(await check()).toEqual({ type: "failed", response: { status: 400, data: reason.body } })
    expect(await predictions()).toBe(0)
  })

  test.each<Answer>(["network error", "hang", { status: 504 }])("found but failed, without a reason: %j", async answer => {
    servers.one = { ...servers.one, transaction: { successful: false }, submissions: [answer] }
    const result = check()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toEqual({ type: "failed", response: { status: 400, data: rejected("tx_failed").body } })
  })

  test("expired", async () => {
    servers.one.closedAt = expiresAt + 1
    expect(await check()).toEqual({ type: "cannot-apply" })
    expect(round()).toEqual(lookups)
  })

  test("sequence used by another transaction, also without an expiry", async () => {
    servers.one.sequence = "42"
    expect(await check({ expiresAt: null })).toEqual({ type: "cannot-apply" })
    expect(round()).toEqual(lookups)
  })

  test("still open, so it is sent again to the same server", async () => {
    servers.one.submissions = [{ status: 504 }]
    expect(await check()).toEqual({ type: "open" })
    expect(round()).toEqual([...lookups, "/transactions"])
    expect(new Set(asked())).toEqual(new Set(["one"]))
  })

  test("success and failure of sending it again are final, other rejections are not", async () => {
    servers.one.submissions = [rejected("tx_bad_seq"), rejected("tx_too_late"), accepted, rejected("tx_failed")]
    const types = []
    for (let i = 0; i < 4; i++) types.push((await check()).type)
    expect(types).toEqual(["open", "open", "succeeded", "failed"])
  })

  test("a server that is behind never says that it cannot apply", async () => {
    // It has neither the account's new sequence number nor the transaction, which is in the ledger already
    servers.one = { ...servers.one, closedAt: expiresAt - 600, submissions: [rejected("tx_bad_seq")] }
    expect(await check()).toEqual({ type: "open" })
    servers.one.sequence = undefined
    expect(await check()).toEqual({ type: "open" })
  })

  test("asks only a server whose history reaches back to the submission", async () => {
    servers.one = { ...servers.one, elder: 1001, closedAt: expiresAt + 1 }
    servers.two = { ...servers.two, elder: 1000, transaction: { successful: true } }
    expect(await check()).toEqual({ type: "succeeded" })
    expect(asked()).toEqual(["one", "two", "two", "two", "two"])
  })

  test("unknown if all answered, but none reaches back far enough", async () => {
    servers.one.elder = servers.two.elder = 1001
    expect(await check()).toEqual({ type: "unknown" })
  })

  test("open if one does not reach back far enough, and the other cannot be reached", async () => {
    servers.one.elder = 1001
    servers.two.broken = "network error"
    expect(await check()).toEqual({ type: "open" })
  })

  test("open if no server can be reached", async () => {
    servers.one.broken = servers.two.broken = "network error"
    expect(await check()).toEqual({ type: "open" })
  })

  test.each<Answer>(["network error", "hang", { status: 503 }, { status: 403 }])(
    "a server that fails during the round proves nothing, and the next round asks another: %j",
    async answer => {
      await client.getServerInfo("https://one.test")
      servers.one.broken = answer
      servers.two.transaction = { successful: true }
      const first = check()
      await vi.advanceTimersByTimeAsync(5000)
      expect(await first).toEqual({ type: "open" })
      expect(await check()).toEqual({ type: "succeeded" })
    }
  )
})

test("getLatestLedger asks once", async () => {
  servers.one.broken = "network error"
  expect(await submission.getLatestLedger(false)).toBe(2000)
  await client.getServerInfo("https://two.test")
  requests = []
  expect(await submission.getLatestLedger(false)).toBe(2000)
  expect(requests).toEqual([])
})
