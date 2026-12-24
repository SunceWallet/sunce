---
id: T00
title: Test harness with fake Horizon servers
status: done
needs: []
spec: ["8 (testing)"]
meets: []
---

## Goal

Any agent can check app behaviour with one command, offline and with the same result every time. Later tasks write their "[e2e]" criteria against this.

## Files

- new: `e2e/` (`playwright.config.ts`, `fake-horizon.ts`, `app.ts`, `harness.spec.ts`), `scripts/check-baseline.mjs`, `scripts/check-baseline.json`
- `package.json`, `package-lock.json`: add `@playwright/test` as a dev dependency, and the scripts below
- `.github/workflows/test.yml`, `.gitignore`

## Contract

```bash
npm run test:unit    # vitest run --dir src
npm run test:e2e     # builds the web app if needed, then runs e2e/. Takes a file name to run one
npm run test:perf    # tests tagged @perf, 5 runs, prints medians. Not in CI
npm run test:live    # tests tagged @live, read-only, against the real servers. Not in CI
npm run check        # type and lint errors compared with the baseline
```

```ts
// e2e/fake-horizon.ts — one ledger, three servers in front of it
export type ServerName = "sdf" | "stellarx" | "lobstr"
export type ServerMode =
  | "up"
  | "down" // connection refused
  | "hang" // accepts, never answers
  | "lose-replies" // handles the request, then drops the connection
  | { status: number }

export interface FakeHorizon {
  setMode(server: ServerName | "all", mode: ServerMode): void
  setElderLedger(server: ServerName, ledger: number): void // answers as in the table in spec 3.2
  setLag(server: ServerName, ledgers: number): void // does not know the latest ledgers yet
  setLatency(ms: number): void
  /** Moves the ledger close time and the Date header, for example past a transaction's expiry */
  advanceTime(seconds: number): void
  addAccount(account: { id: string; balance: string; signers?: string[]; offers?: number; testnet?: boolean }): void
  /** Adds transactions with envelopes, effects and paging tokens, and updates balances */
  addPayments(accountID: string, payments: { amount: string; from?: string; pathPayment?: boolean }[]): string[] // hashes
  /** The ledger a transaction is in, for use with setElderLedger */
  ledgerOf(hash: string): number
  requests: { at: number; server: ServerName; method: string; path: string; query: URLSearchParams; stream: boolean }[]
  submitted: { hash: string; envelopeXdr: string; server: ServerName; applied: boolean }[]
}

// e2e/app.ts — a Playwright fixture
export const test // provides: horizon: FakeHorizon, services: FakeServices (what the multisig service and StellarGuard received), and
// startApp(options?: { accounts?; settings?; keepStorage?: boolean }): Promise<Page>
```

## Do

A prototype of this ran on 2026-12-23 against the unchanged production build. It showed balances, delivered a stream event, and reproduced B1 and B2 in 12 s. What made it work:

- **No app changes.** Chrome maps the real host names to local HTTPS servers, for the page, the worker and streams alike: `--host-resolver-rules="MAP horizon.stellar.org:443 127.0.0.1:<port>,…,MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1"` and `--ignore-certificate-errors`. The `~NOTFOUND` rule means no test can reach the internet.
- Create the self-signed certificate at test start with `openssl`. Do not commit one.
- Seed accounts by writing `sunce:keys` to `localStorage` before the page loads. `createStore` from `key-store` produces the value, and its `saveKey` is async. Use random key pairs only. Without this, the web build shows its built-in testnet accounts.

Also:

1. Submitting to the fake checks sequence and expiry, applies payments, trustlines, orders and options, and answers as Horizon does, including `tx_bad_seq`, `tx_too_late` and the original result for an identical envelope.
2. Fake the other hosts the tests need: a multisig service found through `stellar.toml`, and StellarGuard. Everything else stays unreachable.
3. `check-baseline.mjs` runs `tsc --noEmit` and `eslint --ext .ts,.tsx src` at the same time, and counts errors per file and rule. It fails only when a count rises. Today there are 94 type errors and 142 lint errors, so **`npm test` fails on `master`**, and its `eslint` step has no path and checks nothing.
4. Run tests in parallel, each with its own servers, ports and browser profile.

## Done when

- [check] `npm run test:e2e` passes twice in a row, in under 2 minutes, with the network switched off or blocked.
- [check] `npm run check` passes on an unchanged checkout, and fails after adding `const x: number = "a"` to a source file.
- [e2e] `harness.spec.ts` shows that each part works: balance shown, stream event updates it, each `ServerMode`, history limits as in spec 3.2, a payment sent through the UI arriving in `submitted`, and `keepStorage` keeping an account over a restart.
- [e2e] The same file has a test each for B1 and B2, marked as expected failures (`test.fail()`). T01 and T09 remove the mark. This proves the harness can see the bugs.
- [check] CI runs unit tests, e2e tests and `npm run check`, and is green on the PR.
