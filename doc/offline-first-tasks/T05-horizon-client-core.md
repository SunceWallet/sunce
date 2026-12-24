---
id: T05
title: Horizon client core
status: todo
needs: []
spec: ["3.2", "6.1"]
meets: [A3, A12]
---

## Goal

A tested module that chooses servers, fails over and applies the history rule. Nothing uses it yet.

## Files

- new: `src/Workers/lib/horizon-client.ts` and its test

## Contract

```ts
export interface HorizonServers {
  mainnet: string[] // preferred server first
  testnet: string[]
}

export interface HorizonReply {
  response: Response
  server: string
  /** From the Latest-Ledger header. Missing on some answers, such as 404 */
  ledger?: number
}

export interface ServerInfo {
  elderLedger: number
  latestLedger: number
  latestLedgerClosedAt: number // unix seconds
}

export interface HorizonClient {
  /** Requests wait until this was called once */
  configure(servers: HorizonServers): void
  request(
    testnet: boolean,
    path: string,
    options?: { cursor?: string; init?: RequestInit; priority?: number; timeout?: number }
  ): Promise<HorizonReply>
  /** For libraries that need a server URL. Tries the next server if the task fails like a dead server */
  withServer<T>(testnet: boolean, task: (server: string) => Promise<T>): Promise<T>
  /** For streams */
  pickServer(testnet: boolean, cursor?: string): Promise<string>
  reportResult(server: string, ok: boolean): void
  /** From the root endpoint, at most `maxAge` ms old. Default: 1 h */
  getServerInfo(server: string, maxAge?: number): Promise<ServerInfo>
  /** May a short page from this server be the end of history? */
  isEndOfHistory(testnet: boolean, server: string): Promise<boolean>
  /** Highest ledger seen so far */
  latestLedger(testnet: boolean): number | undefined
}

export function createHorizonClient(deps?: { fetch?: typeof fetch; now?: () => number }): HorizonClient
export const horizonClient: HorizonClient

/** Every configured server answered, and none reaches back to the cursor. Error name: "HistoryUnavailableError" */
```

`testnet: boolean` is how the rest of the code names the network.

## Do

Follow spec 6.1. Points that are easy to miss:

- The timeout (default 5 s) ends when the response headers arrive, not the body.
- Fail over on network errors, timeouts, 429 and 5xx. Return all other answers.
- `request` makes one pass over the servers and then rejects. Callers decide about retrying.
- If every server is marked unhealthy, try them anyway.
- A cursor's ledger is the token divided by 2^32. Use `BigInt`. Effect cursors look like `123-1`. `now` has no ledger.
- If a server that might reach back is unreachable, reject with a normal error, not `HistoryUnavailableError`.
- `isEndOfHistory` is true only when the oldest ledger of **every** configured server is known and none is older than this server's.
- Limit requests per server with `p-queue`, as today. Start with 12 per second, which is today's total over three servers. T09 tunes it.
- `resolveHorizonEndpointURL` already builds URLs, including for custom servers with a path.

## Done when

- [unit] With a fake `fetch` and clock:
  - failover for a network error, a timeout, 429 and 503, and no failover for 400 and 404
  - servers are used in the configured order
  - an unhealthy server is skipped for 30 s, then 60 s, up to 5 min, and is tried when all are unhealthy
  - a single custom server never leads to a request elsewhere
  - `request` waits for `configure`
  - the request limit holds per server
- [unit] The history rule: all three LOBSTR rows in spec 3.2, for transaction and effect cursors, `HistoryUnavailableError` only if every server answered, and `isEndOfHistory` with the longest-history server down.
- [check] `git grep -n horizon-client -- src` finds only the new files.
