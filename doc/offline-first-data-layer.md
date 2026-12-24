# Offline-first data layer

Status: revision 2, implemented on 2026-12-24, except for the separate work at the end of section 8. Every criterion in section 2 has an automated test, see [T22](offline-first-tasks/T22-acceptance.md). Not checked on phones yet ([H01](offline-first-tasks/H01-check-indexeddb-on-phones.md), [H02](offline-first-tasks/H02-acceptance-on-phones.md)).
Section 3 describes the app before this work.
Researched 2026-12-22 against `440723e9`, revised 2026-12-23 after checking the design against the code and the live servers. Runtime tests used the existing local web build, which may predate the last two commits.

## 1. Summary

**Problem.** The app keeps blockchain data in memory only. Every start waits for the network, one failed request can break a screen until the app is reloaded, and nothing can be read offline.

**Proposal.** Five steps, each shippable once the steps it needs are done (section 8):

1. Fix three request bugs that need no new design.
2. Send all Horizon traffic through one client that fails over between servers.
3. Track every direct submission until its real outcome is known.
4. Save account balances and open orders, and show them at once on the next start.
5. Save transaction history.

**What is cached.** Transactions never expire, because public Horizon servers delete old history (section 3.2). Balances and orders are shown from the cache while they refresh. Order books, quotes, fees and sequence numbers are never cached.

**Storage.** About 10–11 KB per transaction. A typical account needs about 0.5 MB per year, a busy one 4–19 MB. Size is not a constraint, so the design prefers simple storage over compact storage.

## 2. Requirements

### Goals and acceptance criteria

| # | Given | When | Then | Step |
|---|---|---|---|---|
| A1 | An account was opened before | The app starts with no network | Balances, open orders and history show from the cache, with their age. No endless spinner | 4, 5 |
| A2 | The app started offline | The network returns | Data refreshes without a restart | 2 |
| A3 | One of several Horizon servers is down, slow or rate limiting | The user opens any screen, sends or trades | Another server is used. No error is shown | 2 |
| A4 | All servers fail | Any screen loads | Cached data stays visible, marked as not updated. The app keeps retrying | 4, 5 |
| A5 | A transaction was downloaded once | It is needed again, including after a restart | It is not downloaded again, except where pages overlap | 5 |
| A6 | The app was closed for a while | It reopens | Only newer transactions are fetched, with no silent hole in the history | 5 |
| A7 | An account is open and nothing happens on it | One minute passes | At most 2 requests are made for it, plus stream reconnects | 1, 2 |
| A8 | Data is cached | The app starts | Cached balances appear within 100 ms of the account list, before the worker or network responds | 4 |
| A9 | A direct Horizon submission times out | The user waits, closes the dialog or restarts | The app reports the real outcome and never invites a second payment while the first may still succeed | 3 |
| A10 | Account data is stale or the app is offline | The user tries to send, trade or change the account | The app refreshes first, or explains that a connection is needed. It never builds a transaction from unconfirmed data | 4 |
| A11 | An account is removed from the wallet | - | Its cached data is deleted | 4, 5 |
| A12 | All servers are healthy | An account is opened with an empty cache | It is no slower than today (about 3 s on the same setup) | 2 |

### Non-goals

- Signing or queueing transactions offline
- Our own backend or indexer
- Migrating from Horizon to Stellar RPC
- Upgrading React or replacing Suspense
- Downloading full history without being asked
- Saving testnet data (section 6.3)
- Tracking outcomes of transactions submitted by StellarGuard, LOBSTR Vault or the multisig service. They are sent by those services, not by the app
- Asset metadata, known accounts and startup weight (section 8, "Separate work")

## 3. What happens today

### 3.1 Bugs found

Confirmed by running the build, unless marked *(code)*, which means found by reading only.

| # | Bug | Evidence | Where |
|---|---|---|---|
| B1 | **Endless history loop.** If fewer than 15 transactions pass the filters, the app asks for "older" ones forever. *(code)* Failed requests count as empty pages, so it also loops when requests fail | An account with under 15 transactions sent 65 identical requests in 20 s. That is about 12,000 per hour across three servers, against a default Horizon limit of 3,600 per hour per IP | `useFilteredTransactions.ts:16-30`, `stellar-subscriptions.ts:395` |
| B2 | **One dead server breaks the account.** Failed requests are not tried elsewhere, and the error is remembered until reload | With only `horizon.stellar.org` blocked, the account card showed "Failed to fetch" for the whole 40 s test. The two healthy servers were not tried | `_caches.ts:49-69` |
| B3 | **Offline start never recovers.** Server selection runs once, at load | Balances were still missing 25 s after the network returned | `stellar.tsx:24-40`, `:116` |
| B4 | **Idle polling multiplies.** "Nothing changed" is treated as "try again", up to 5 more times | 25 requests in 18 s for one idle account after its 60 s poll, and still going when the test ended | `subscription.ts:96-110` |
| B5 | **History silently cut short.** A server with short history answers as if the history ended there (section 3.2) | From the same cursor, LOBSTR returned an empty page and SDF returned more transactions | `stellar-network.ts:863` |
| B6 | **Latest effect misread.** A page of results is parsed as a single record, so its cursor is always empty | Streams always reconnect with `cursor=now`, so events between connections are missed until the next poll. It also makes the first polls look like changes, which feeds B4 | `stellar-network.ts:799-816` |

Smaller findings:

- *(code)* `useForceRerender` never re-renders, because `counter++` returns the old value (`util.ts:82`).
- *(code)* Submitting a transaction is cut off after 10 s by the shared queue timeout (`stellar-network.ts:120`). Horizon can take longer, so a payment may succeed after the user sees a failure.
- *(code)* Live open-order updates ask for one page without a limit, so accounts with more than Horizon's default of 10 orders lose the rest (`stellar-network.ts:549`).
- *(code)* The home domain cache is written but does not prevent requests. Domains without a `stellar.toml` are fetched again on every start.
- *(code)* Expired `localStorage` cache values are never deleted. On web they share a small quota with the encrypted keys (`sunce:keys`), so a full cache could make saving a key fail.
- The asset list host `ticker.kamni.io` no longer resolves, so asset search has no remote results.
- The stellar.expert directory returns 10 records per page and only the first page is read, so almost no known accounts are recognised.

### 3.2 Horizon servers

| Server | Oldest history | Notes |
|---|---|---|
| horizon.stellar.org | 2025-11-13 (about 13 months) | Closes idle streams after about 10 s |
| horizon.stellarx.com | Same | Same |
| horizon.stellar.lobstr.co | 2026-11-21 (about 1 month) | Includes `result_meta_xdr`: 88 KB per transaction, against 17 KB on the others |

**A server with short history does not reliably say so.** Tested on LOBSTR on 2026-12-23, for an account with transactions before and after its cut-off:

| Request | LOBSTR | SDF |
|---|---|---|
| Newer than an April cursor | `200`, starting at 1 December. April to November skipped | `200`, starting at 20 April |
| Older than an April cursor | `410` | `200` with records |
| Older than LOBSTR's own oldest record | `200` with an empty page | `200` with records |

So neither a short page, an empty page nor the absence of a `410` proves anything about history. Each server's root endpoint reports `history_elder_ledger`, the oldest ledger it has. The design relies on that instead.

Also:

- Requests rotate across all three, so consecutive pages of one list come from servers with different history.
- The app limits itself to 4 requests per second per server. Rotation makes that 12 per second in total.
- Every stream reconnect counts as a request. At one per 10 s that is 360 per hour per account, so 10 accounts would use the whole default limit of one server.
- Browsers can read only the `Date` and `Latest-Ledger` headers from these servers, so `Retry-After` is not available to the app. `Latest-Ledger` was present on a successful response but not on a `404`.
- SDF says Horizon "is nearing end-of-life" and will be deprecated in favour of RPC, which keeps about 7 days of history. No date found. Cached history will become more valuable, and it should not be stored in Horizon's own JSON format.

### 3.3 Startup

Measured on a Mac with the build served locally. Phones will be slower, and there is no phone baseline yet.

| Step | Time |
|---|---|
| Account names visible | 0.25–0.4 s |
| First balance visible | 1.2–1.5 s, after server checks, account and issued-asset requests |
| Opening an account | 37 requests in about 3 s, 12 of them pages of history |

Three things block the first balance today: the server health check, the start of the net worker, and the account request. The live data hooks wait for all three.

## 4. Storage estimate

Sample: 60 random EURMTL holders, all transactions within SDF's 13-month window, capped at 1,000 per account. The stored sizes were first measured with binary envelopes and are raised here by a third for base64.

| Account | Transactions | Horizon JSON | Stored |
|---|---|---|---|
| No recent activity (25 of 60) | 0 | 0 | 0 |
| Median | 46 | 0.7 MB | 0.5 MB |
| 75th percentile | 58 | 0.9 MB | 0.7 MB |
| 90th percentile | 465 | 6.4 MB | 4.4 MB |
| Busiest sampled (extrapolated) | about 2,300 per year | - | about 19 MB per year |

- Transactions are large because most are batch distributions, averaging 84 operations. Only 5% were sent by the account itself.
- Links, results and fee metadata are dropped. The UI uses none of these.
- A transaction shared by several of the user's accounts is stored once per account. This costs space but makes deletion and sync much simpler.
- Ten accounts at the 90th percentile over five years come to roughly 200 MB. Browsers allow an origin a share of the disk: up to 60% in Chrome and Safari, 15% in iOS app web views.
- Speed is not a concern: with 2,000 records of about this size, IndexedDB read the newest 15 in 3 ms and wrote all 2,000 in 0.7 s (desktop).

Trading bots could be far larger, which is why older history is loaded only on request.

## 5. Options considered

| Option | Verdict |
|---|---|
| **IndexedDB** | **Chosen.** One implementation for web, Electron and Cordova, readable from both the UI and the worker |
| Service worker HTTP cache | No. Not available in the Cordova or Electron builds, and it caches URLs, which differ by server and cursor for the same transaction |
| TanStack Query with persistence | No. Version 5 needs React 18. Version 4 works, but it stores query results, so it does not solve merging history |
| Native SQLite | No for now. Three implementations. Reconsider if iOS deletes our data in practice |
| More `localStorage` | Not for blockchain data: small quota, blocks the UI, shared with keys on web. Used only for the few pending submissions |

Library: `idb`, a thin promise wrapper. Dexie also works, but its query features are not needed.

**Who reads and writes.** The worker writes everything, because it receives the server's data before local predictions are applied. The UI reads snapshots directly, because waiting for the worker to start would miss A8.

## 6. Design

```
Screens ── hooks ── _caches.ts ◄── snapshots, read once at startup ─┐
                        ▲                                       IndexedDB
                        │ updates                                   ▲
                    net worker ── writes snapshots, transactions ───┘
                        └─ Horizon client ── servers
```

### 6.1 Horizon client

All Horizon traffic goes through one client in the net worker. Callers pass the network, not a server URL.

**What moves to it.** Besides the `fetch` calls in `stellar-network.ts`:

- the account effects and order book streams
- submission and `createTransaction`, which use only the first server today
- `useHorizon()` and other `Horizon.Server` instances on the UI side: the destination check, the data entry and transaction request dialogs, withdrawals
- `Horizon.Server` in SEP-10

**Choosing a server:**

- **Preferred server** instead of rotation, so lists and balances stay consistent. Switch only on failure. LOBSTR is tried last. The startup health check is removed, since real requests reveal server health.
- **Failover:** on a network error, timeout, 429 or 5xx, try the next server. The timeout is 5 s to the first response byte, so a slow phone connection downloading a large page is not mistaken for a dead server.
- **After all fail,** background work retries after 1, 2, 4 … 60 s with random jitter.
- **Unhealthy servers** are skipped for 30 s, doubling to 5 min.
- **Answers are not failures:** 404 and other 4xx are returned as they are, except where the history rule below applies.
- **Streams** move to the next server after repeated failed connections, and continue from the last seen cursor.
- **Custom server only:** if the user chose this setting, never contact another server.
- **Coming back online** or resuming the app triggers an immediate retry. `navigator.onLine` is only a hint, because it can be true with no working connection.
- **Errors are never remembered.** The next read tries again.

**Request limit.** With one preferred server, today's limit of 4 per second would turn the 3 s account opening into about 9 s. Allow short bursts at startup and when an account opens, and keep the hourly total under Horizon's limit. Set the numbers by measuring against A12.

**History rule.** Applies to every request that pages through history or resumes from an old cursor:

1. Read `history_elder_ledger` from the server's root endpoint. Keep it for an hour.
2. A cursor's ledger is the token divided by 2^32. Do not use a server whose oldest ledger is newer than that.
3. When paging backwards, a short or empty page means the end of history only when it comes from the server with the oldest history of all configured servers. If that server cannot be reached, the end stays unknown.

**Predicted updates.** After a submission the app applies the expected change before the server confirms it. These predictions are stored per server URL today. Store them per network, otherwise a failover loses them or leaves them in place.

### 6.2 Submitting transactions

A timeout does not mean failure. These rules cover transactions the app sends to Horizon itself.

**Before sending,** the sender saves to `localStorage`: the signed envelope, hash, account, network, sequence, expiry if any, and the current ledger. This is separate from the cache, which may be deleted at any time. If saving fails, submission continues and is tracked until the app closes.

**Sending.** Submission leaves the shared 10 s queue timeout and waits up to 60 s. On a network error, the **identical** envelope goes to the next server. The network can apply it at most once.

**When the answer is unclear** (timeout, 504, network error), show "Checking whether it went through", not "failed". Then repeat every few seconds:

1. Pick a server whose history reaches back to the saved ledger.
2. Read its latest closed ledger time and the source account's sequence number.
3. **After that,** look up the hash on the same server. The order matters: it prevents a server that is behind from giving a false "not found".

| Result | Meaning |
|---|---|
| Found, `successful: true` | Succeeded |
| Found, `successful: false` | Failed. A failed transaction is also found by its hash |
| Not found, and the ledger time is past the expiry | Can never apply |
| Not found, and the account's sequence has reached the transaction's | Can never apply. This also settles transactions without an expiry |
| Not found otherwise | Still open. Resend the identical envelope and keep checking |

- Require two "can never apply" results at least 10 s apart, because one URL may be served by several machines.
- A clear rejection of the first attempt is final. After any resend, `tx_bad_seq` and `tx_too_late` are not: they may mean the first attempt succeeded, so check again.
- If no available server reaches back far enough, say the outcome is unknown and let the user dismiss the entry.

**After a restart,** continue with any saved submissions. Delete each entry once its outcome is shown.

**New transactions meanwhile.** Single-signature transactions expire after 90 s: block new ones from the same account until the outcome is known. For those with a longer or no expiry, check actively for 2 minutes, then list them as pending and warn before a new one.

### 6.3 Store

A separate IndexedDB database, `sunce-cache`. It never contains keys, settings, login tokens or pending submissions. It can be deleted at any time without losing anything but old history.

| Table | Key | Content |
|---|---|---|
| `snapshots` | type, account | Latest account data or open orders as the server sent them, time fetched, ledger |
| `transactions` | account, paging token (zero-padded) | Hash, base64 envelope, time, source, sequence. For path payments, also this account's own effects |

- **Mainnet only.** Testnet is reset from time to time under the same name, and an app opened later cannot reliably tell old data from new.
- **The stored range is the first and last key** of an account. Transactions are only ever added at either end, so there is nothing else to track except one flag, "end of history reached", saved as a snapshot.
- **Server data only.** Save values before predicted updates are applied.
- **Wallet accounts only.** The same hooks also load other people's accounts, for example when reviewing a transaction.
- **Effects are saved only when fetched successfully.** If missing, they are fetched the next time the transaction is shown.
- Operations are not stored separately. The app already decodes them from the envelope.

**Life cycle:**

- **Account removed:** delete its keys from both tables. If another wallet entry uses the same account, keep them.
- **Schema change:** migrate, or drop and refetch. Close the old connection when another tab upgrades.
- **Storage full or unavailable:** stop writing and keep working from the network.
- **The OS or browser deletes it:** treat as a first start. On web this can also delete the keys, which live in the same origin, so call `navigator.storage.persist()` where it exists. That is worth doing regardless of this project.

### 6.4 Showing saved data first

Hooks keep their signatures, and most of the work happens in the existing `_caches.ts`.

- At startup the UI reads all snapshots once and fills the in-memory caches. Suspense waits for this read, not for the network.
- Cache keys change from the list of server URLs to the network. Today a different server list clears everything, which would wipe the snapshots just loaded.
- Live data hooks must return cached values before asking for the worker. Today `useNetWorker()` suspends first.
- Subscribing already fetches fresh account data and orders, so refreshing after start needs no new code.
- Never replace a snapshot with one from an older ledger. Use the `Latest-Ledger` header.
- Save the complete list of open orders, not the first page.

### 6.5 Confirmed data

Once balances can come from disk, they can be days old. Eleven components and hooks build transactions from what is on screen, and `createTransaction` picks the 90 s or 30-day expiry from those signers.

**Account data is confirmed** when it was fetched, or checked and found unchanged, in this session within the last 2 minutes. Resuming the app clears this until the next refresh.

- `createTransaction` refuses unconfirmed data. This is the one place that enforces A10.
- `createTransaction` takes the signers for the expiry from the account it fetches anyway, not from the screen.
- Send, trade, signer, trustline, data entry and account merge actions are disabled until the data is confirmed. Offline, they give the reason. Receive and history keep working.

### 6.6 History sync

The risk with a saved list is a silent hole. Every request follows the history rule in 6.1, and each page is written in one database transaction.

- **First time:** fetch the newest page, going backwards.
- **Newer:** from the newest saved token, fetch forward until a page is not full.
- **Older:** fetch from the oldest token only when the user scrolls. Stop at the end of history or on an error, even if filters hide everything.
- **Page size:** 50 while syncing. A page of 200 is about 3.4 MB of JSON on SDF, and would be about 17 MB on LOBSTR.
- **Live events never write directly.** They start a "newer" sync. If the transaction named by the event is missing, the server is behind: retry, up to 5 times.
- **If no server can continue:** when every configured server has answered and none reaches back to the newest saved token, delete that account's saved history and start again. This takes about 13 months without opening the app. If a server is merely unreachable, keep the data and wait.

### 6.7 Live updates

- Stream only the account on screen, reconnecting from the last seen effect rather than from "now".
- Check every account, including the one on screen, once a minute with one small effects request each. This keeps its data confirmed (6.5) and drives desktop notifications.
- A new effect triggers **one** refresh of the account, new transactions and offers. If the server has not caught up with the event yet, retry. A poll that finds nothing new does not.
- As a safety net, refresh the visible account when it is opened, on resume and every 10 minutes.

### 6.8 Screens

- Offline with nothing cached shows an empty state with a retry button.
- One status line shows the state: "Offline · updated 5 min ago" or "Updating…".

## 7. Caching rules

*Fresh for* means no request is made. After that, the cached value is shown while it refreshes. *Offline* says what the user sees.

| Data | Today | Fresh for | Offline |
|---|---|---|---|
| Transactions | Memory | Forever | Shown |
| Effects of path payments | Memory, one request each | Forever, once fetched | Shown |
| Account: balances, signers, data | Memory | Until an effect arrives. Always refreshed at startup | Shown with age |
| Assets issued by the account | Refetched with every account update | 1 h | Shown |
| Open orders | Memory | Until an effect or own change. Always refreshed at startup | Shown with age |
| Order book, swap quotes | Memory or none | Never saved | Unavailable |
| Sequence number, time bounds, destination check | Fetched when building | **Never cached** | Action disabled |
| Federation addresses | Memory, 10 min | Always resolve before paying | Unavailable |
| Login tokens (SEP-10) | Memory | **Never on disk** | - |
| Pending signature requests, transfer services | Memory | Unchanged | Unavailable |
| Saved addresses | `localStorage`, synced | Unchanged, already works offline | Shown |
| Asset names, logos and known accounts | `localStorage`, browser cache | Unchanged here, see "Separate work" | Shown if cached |

## 8. Delivery

| Step | Content | Needs | Meets |
|---|---|---|---|
| 1. Request bugs | B1, B4, B6, `useForceRerender` | - | A7 in part |
| 2. Horizon client | Section 6.1, live updates (6.7). Fixes B2, B3, B5 | - | A2, A3, A7, A12 |
| 3. Submission outcomes | Section 6.2 | 2 | A9 |
| 4. Saved balances and orders | IndexedDB, `snapshots`, confirmed data, status line, account removal, `storage.persist()` | 2 | A8, A10. A1, A4 and A11 for balances and orders |
| 5. Saved history | `transactions`, history sync | 2, 4 | A5, A6. A1, A4 and A11 for history |

The steps are split into tasks in [offline-first-tasks](offline-first-tasks/README.md). Steps 3 and 4 do not depend on each other. Start with step 1: B1 alone can use up a user's request limit, which then looks like Horizon being unreliable.

**Traps in step 1:**

- **B1:** stop at the end of history *and* on a failed request.
- **B4:** drop the retries for the 60 s poll only. For streamed events they cover servers that are behind, and rotation continues until step 2.
- **B6:** once the latest effect is read correctly, it is also sent to subscribers at startup. Desktop notifications must ignore it, or every start announces an old payment.

**Check before step 4:** that IndexedDB works and survives a restart in Electron, which loads the app from `file://`, and in the iOS and Android web views, from both the UI and the worker. The phones need a person, so they are checked last and do not hold up step 4. Until then we assume that it works there.

**Testing.** Tests run in Node, so the store needs `fake-indexeddb` as a dev dependency. Unit tests:

- failover and server choice, including the custom-server-only setting
- the history rule: all three LOBSTR cases in section 3.2, the server with the oldest history being down, an interrupted sync
- every row of the outcome table in 6.2, and a server that is behind
- `createTransaction` refusing unconfirmed data

The four runtime scenarios used here (online, offline start, all requests failing, one server down) become automated tests: Playwright drives the production web build against local fake Horizon servers. A prototype showed that this works without changing the app, including the worker and streams, and it reproduced B1 and B2. `npm test` cannot serve as a gate, because its type check already fails on `master` and its lint step checks no files.

**Separate work.** Independent of this design, and can ship at any time:

- **Asset list:** replace the dead host with stellar.expert.
- **Known accounts:** look up each address instead of reading the first 10 records.
- **Metadata caches:** use the home domain cache, remember domains without a `stellar.toml`, delete expired `localStorage` values.
- **Startup weight:** JavaScript is about 940 KB gzipped, including a second copy of the Stellar SDK in the worker. Load dialogs after first paint, remove the fixed 500 ms splash delay, review the duplicate SDK.

## 9. Risks

- **iOS storage deletion.** I found no official statement on how long IndexedDB lasts inside an app web view. The WebKit source suggests that it is deleted only when storage runs low. This is confirmed on a device only at the end (H01), so old history relies on it untested until then.
- **Stale balances mislead.** Always show the age, and never build a transaction from unconfirmed data.
- **Privacy.** Account history will be on disk, unencrypted. It is public data, but it shows which accounts belong to this device. The biometric lock does not protect it.
- **More load on one server.** The preferred server receives traffic now spread over three. Steps 1 and 2 must reduce requests before the limit is raised.
- **Later notice of payments.** Accounts not on screen update up to 60 s late, including desktop notifications.
- **Effects may miss some offer changes.** The code already notes this. Orders cancelled on another device may stay visible for up to 10 minutes.
- **Sample bias.** The estimate uses EURMTL holders, who receive many batch distributions.

## 10. Decisions

Agreed on 2026-12-22:

1. **Old history** loads only on scroll. No "download full history" option for now, so history that ages out of the servers before the user scrolls to it is lost.
2. **LOBSTR server** stays, as the last fallback.
3. **Asset list source** becomes stellar.expert.
4. **New dependencies:** `idb`, and `fake-indexeddb` for tests.

Proposed in revision 2, agreed by approving this document:

5. **Unresolved submission:** block new transactions from that account while a 90 s transaction is open. Warn for longer ones.
6. **Accounts not on screen** update once a minute instead of streaming.
7. **Testnet data** is not saved.
8. **After about 13 months away,** an account's saved history restarts instead of showing a gap.
9. **New dev dependency:** `@playwright/test`, for the automated runtime tests.

## Sources

- [Stellar: Horizon status and RPC history](https://developers.stellar.org/docs/data/apis)
- [Stellar: Horizon to RPC migration](https://developers.stellar.org/docs/data/apis/migrate-from-horizon-to-rpc)
- [Stellar: submission errors and resubmitting](https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/error-handling)
- [Stellar: rate limiting](https://developers.stellar.org/docs/data/apis/horizon/api-reference/structure/rate-limiting)
- [WebKit: storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/)
- [MDN: storage quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
