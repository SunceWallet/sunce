# Trades in the transaction history

Status: approved on 2026-12-24 and revised the same day after a review against the code and mainnet. All three tasks are done. For [SunceWallet/sunce#135](https://github.com/SunceWallet/sunce/issues/135).
Written 2026-12-24 against `abb8d2e4`. Builds on the saved history of the [offline-first data layer](offline-first-data-layer.md), called "the data layer spec" below.

## 1. Summary

**Problem.** When somebody else's transaction fills one of your open orders, your balances change, but the history shows nothing.

**Cause.** The history comes from Horizon's `/accounts/{id}/transactions`, which leaves those transactions out.

**Proposal.** Download the account's effects along with its transactions, and save both as one history. Effects report fills, and also the exact amounts of the account's own transactions. That replaces the separate effects request for each path payment.

## 2. Requirements

### Goals and acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| R1 | An account has an open order | Another account's transaction fills it, fully or in part | The history shows a row with the time, the amount sold and the amount bought |
| R2 | The account is on screen | An order is filled | The row appears within 5 s, without a manual refresh |
| R3 | Orders were filled while the app was closed | The app opens | Those fills appear at their place in time, with none missing or shown twice |
| R4 | Fills were loaded once | The app starts offline | They show from the device |
| R5 | One transaction fills orders of the account several times | - | One row for each pair of sold and bought asset, with the sums |
| R6 | One transaction pays the account and also fills its order | - | The transaction and the fill each have their row. No amount is counted twice |
| R7 | The account's own order was filled at once, fully or in part | - | Its row shows the amounts that were really traded |
| R8 | The account claimed a balance, created a claimable balance, or received a merged account | - | Its row shows the amount, with the default settings too |
| R9 | `/effects` or `/transactions` fails, or a server is behind | The history syncs | Nothing incomplete is saved. Saved history stays visible, and the next sync continues from there |
| R10 | History was saved by an earlier version | The app is updated | Older fills appear too |

All criteria of the data layer spec still hold, above all A5 (no repeated downloads), A6 (no silent hole), A7 (idle requests) and A12 (time to open an account).

### Non-goals

- A details screen for fills. The transaction belongs to somebody else
- Grouping fills into one row per day or per order. Now done, see [a spec of its own](group-trades-in-history.md)
- Showing whether a fill completed the order. An effect does not say what remains
- Deposits to and withdrawals from liquidity pools
- Changes to desktop notifications or to the list of open orders

## 3. Findings

Measured on mainnet on 2026-12-24, on `horizon.stellar.org` unless noted. Samples are small and show what happens, not how often.

| # | Finding | Evidence |
|---|---|---|
| F1 | Fills are missing from `/transactions` | 175 of 176 sampled fills were missing from the order owner's list. The owner had sent the other transaction |
| F2 | Nothing else was missing | 27 EURMTL holders, up to 50 transactions each: the only effects without a listed transaction were 194 trades |
| F3 | `/effects` cannot replace `/transactions` | 17 of 1,143 transactions had no effect for the account. Effects have no memo and no envelope |
| F4 | `/effects` is fast for busy accounts, `/trades` is not | 8 of the most active traders, 200 records: effects 0.31–0.36 s each. Trades took over 5 s for two of them, and one of those also timed out on LOBSTR. The app gives up after 5 s |
| F5 | One request for 200 effects usually covers 50 transactions | True for 26 of 27 holders. For the other one it covered 40% |
| F6 | An order that is filled at once has only `trade` effects | An order asking to sell 6037.2 BTCZ sold 2480.07. Only the effect tells |
| F7 | The sender of a path payment has `trade` effects **as well as** `account_credited` and `account_debited` | Adding all of them would count amounts twice |
| F8 | A new account has `account_created` with a starting balance, and no `account_credited` | 3 of 3 |
| F9 | The position of a transaction works as a cursor for both endpoints, also if that transaction is not in the account's list | Next older and next newer record were the expected ones |
| F10 | The paging rule in section 4.2 works | The code of task 2 returned the same entries as a full download, in both directions, for 14 accounts with 379 to 1,010 entries, up to 716 of them only fills. Not seen: a transaction with more than 200 effects, and servers that differ |
| F11 | Claiming a claimable balance has `account_credited`, creating one has `account_debited` | 5 of 5 and 2 of 2 |
| F12 | A 404 does not mean that an account is unknown, or that the server is behind | 14 dormant EURMTL holders: 7 had history on SDF, but a 404 for both endpoints on LOBSTR. 4 had a 404 on both, although the accounts exist. A 404 has no `Latest-Ledger` |
| F13 | The dust filter hides real payments today | It reads the minimum from the envelope. An incoming path payment of 500 XLM with a tiny minimum counts as dust |
| F14 | The history endpoints do not send `Latest-Ledger` | None of the 3 default servers sends it with `/transactions`, `/effects` or the root page, only with accounts and orders. The fake Horizon sent it everywhere until task 3 |
| F15 | Two answers can differ even on one server | 187 pairs of requests: once, `/effects` had a ledger that `/transactions` did not have yet. The `history_latest_ledger` of the root page, asked just before, was never ahead of either |

## 4. Design

```
/transactions ─┐
               ├─ page builder ── history sync ── store ── hooks ── rows
/effects ──────┘      (new)        (simpler)
```

### 4.1 History entries

One entry per transaction that concerns the account. Its key stays the transaction's paging token, so order and paging do not change.

```ts
export interface BalanceEffect {
  /** Position in the transaction, starting with 1 */
  operation: number
  /** Only for trades */
  offerID?: string
  /** Negative if the account paid it. A trade has two. `asset` as in stringifyAsset */
  amounts: { asset: string; amount: string }[]
}

/** Replaces StoredTransaction */
export interface StoredHistoryEntry {
  pagingToken: string
  createdAt: string
  /** This account's own ones that change a balance. Always complete */
  effects: BalanceEffect[]
  /** Missing if the account only had an order filled by it */
  transaction?: { hash: string; envelopeXdr: string }
}
```

- An effect's paging token is `<operation ID>-<index>`. The transaction's token is the operation ID with its lowest 12 bits set to zero, and those 12 bits are the operation's position. Use `BigInt`.
- Four effect types are kept: `account_credited`, `account_debited`, `account_created` and `trade`.
- Only a `trade` creates an entry without a transaction.
- Effects are not saved as Horizon sends them. That is about 1 KB each, and the data layer spec advises against storing Horizon's format.
- `sourceAccount` and `sourceAccountSequence` are dropped, as nothing reads them.

### 4.2 Building a page

`fetchPage` returns entries instead of transactions, and a flag: **`moreAvailable` tells whether to ask again from the last entry.** Today a page with fewer than `limit` entries means that there are no more. That no longer works, as a page can now have fewer or more.

1. Request 50 transactions and 200 effects at the same time, from the same cursor.
2. Work out which part of the history **both** answers cover (table below). Everything outside of it is dropped.
3. If that leaves no entry at all, and a full page of effects is what ends the covered part, request the next 200 effects and go back to 2. This only happens if a single transaction has more than 200 effects for the account.
4. Return all entries that are left, not just 50. Otherwise a trading account would download most effects several times.
5. `moreAvailable` is true if a **full page** is what ends the covered part. It is false if the latest ledger ends it, even if the other answer was a full page. The sync would otherwise ask the server that is behind over and over.

| Answer | Covers |
|---|---|
| Full page of transactions | Up to and including its last transaction |
| Full page of effects | Up to but **not** including the transaction of its last effect, which may have more |
| Short page, newer (`asc`) | Everything up to the server's latest ledger, see below |
| Short page, older (`desc`) | Everything if `isEndOfHistory`, otherwise back to the server's oldest ledger, see below |
| Any page | Nothing newer than the server's latest ledger |

**Why the latest ledger matters.** The two answers can come from servers that are not equally far, and a ledger can also close between them on the same server (F15). Without this rule, a transaction could be saved without its effects, or a newer entry before an older one. As the sync never goes back, that would be a permanent hole. The older of the two ledgers also goes into `historyLedgers`, so the existing retry for servers that are behind works.

**Where it comes from.** Not from the header, as it is missing (F14). Instead, ask the server's root page **before** the two lists and take its `history_latest_ledger`. What closes later is left for the next sync. An older value is safe too, as it only covers less, so one per server is enough while catching up on many pages.

**One server per page.** The root page only tells about its own server, so all requests of a page go to the same one. If one of them fails, the whole page is repeated with the next server. `onOneServer` in `horizon-client.ts` does that.

**Cursors,** for an entry with token `T`:

| | Transactions | Effects |
|---|---|---|
| Older than `T` | `T` | `T-0` |
| Newer than `T` | `T` | `(T + 4096)-0`, which skips the effects of `T` itself |

**Special cases:**

- `endOfHistory` needs a short page and `isEndOfHistory` from both servers. It must not depend on the number of entries left after step 2.
- **The oldest ledger must be fresh.** `getServerInfo` remembers it for up to an hour, and the server may have deleted ledgers since. Ask again after a short older page has arrived, with a `maxAge` of 0 and before `isEndOfHistory`. Otherwise deleted fills could count as covered.
- **404.** If both answers are one, the page is empty. If only one is, the page fails: a 404 does not say what the server covers (F12), so the other answer cannot be trusted to be complete. With one server per page this should not happen, but a server can have several machines behind it. The next sync tries again.
- **An older page fails if a server has not got to the cursor's ledger yet.** It would leave out what is between its latest ledger and the cursor, and that hole would stay.
- If a server does not tell its latest ledger, the page fails.
- `removeStaleOptimisticUpdates` still gets the hashes of all fetched transactions, including those that were dropped.

The rules go into a new file, `src/Workers/net-worker/history-page.ts`: a pure function for the page, and one for the requests that gets the servers passed in. `history-sync.ts` changes its types, and `extendToNewest` goes on while `moreAvailable`. The `until` option of `syncNewer` goes away, with `isSaved`, the retries and their two tests. Only those tests use it.

### 4.3 From effects to amounts

Per effect, with the operation looked up in the entry's own envelope:

| Effect | Operation sent by this account | Counts as |
|---|---|---|
| Not a trade | Any | Amount of the transaction |
| Trade | No, or the entry has no transaction | **Fill** |
| Trade | Yes, a path payment | Nothing, see F7 |
| Trade | Yes, any other | Amount of the transaction |

"Sent by" means the operation's source, or else the transaction's, compared as base accounts (`M…` addresses).

- **Where:** `prepareTransactions` turns each entry into its rows, **before** the filters and before rows are counted. The filters and the details screen need a decoded transaction, which a fill does not have. An entry with both gives separate rows, so its fill stays when a filter hides its transaction.
- **Transaction row:** sum per asset, without those that add up to zero. If none are left, use `getPaymentSummary` as today, which handles payments to self. Counterparties still come from the envelope.
- **Fill rows:** one per sold and bought asset, with the sums.
- **Details screen:** gets the amounts without trades, as today. It shows them as those of a path payment.

The amounts are a pure function in `src/Generic/lib/paymentSummary.ts`, with `big.js` for all sums.

### 4.4 Saved data

- Raise the version of `sunce-cache` to 2. The upgrade empties `transactions` and deletes the `historyEnd` records. Balances and orders stay.
- **Why not migrate:** old records say nothing about fills, so the whole range would have to be downloaded again anyway.
- **What is lost:** history that no server has any more. Saving history reached `master` on 2026-12-24 and is in no tagged release, so there should be almost none. **This changes if a release comes first.** Then the old range has to be kept and filled in.
- **After the update,** the history is empty until the app is online once. Balances and orders still show offline.
- **Taking task 3 back:** do not just revert it. The old code cannot open version 2, so it would keep nothing on the device. Revert the code, but raise the version to 3 with the same upgrade, as the old code cannot read the new entries either.
- `saveTransactionEffects` goes away in both stores, along with `fetchOwnEffects`, `addMissingEffects`, `SAVED_EFFECTS_TIMEOUT` and `hasPathPayment`.

### 4.5 Screen

A fill looks like the other rows:

```
⇄  Order trade                                   - 10 XLM
   5 minutes ago                                 1.2 USDC
```

- It uses the icon for swaps and the existing grid for amounts.
- It cannot be opened, so it is not a button.
- The text does not say "filled", because the order may still be partly open.
- New key in `i18n/locales/en/account.json`: `account.transactions.transaction-list.item.order-trade`, `"Order trade"`. Like "Swap", it leaves the assets to the amounts on the right. Other languages fall back to English.
- The row of a new order starts with "Place order:" instead of "Order:", so that the two cannot be mixed up.
- Rows are identified by paging token, and fills also by their assets. Today it is the hash, which fills do not have. This includes `applyAccountTransactionsUpdate`, which removes duplicates.
- **"Load more" has to watch the paging token too.** It starts again when the hash of the oldest row changes. If two loads in a row ended with a fill, that would stay `undefined`, and scrolling would stop loading.

**Filters** become pure functions in `src/Generic/lib/transaction.ts`:

- None of them hides a fill. They are against spam, and a fill comes from the user's own order.
- **Claimable balances:** hides a transaction only if all its operations create or claim one **and another account sent them**, with "sent by" as in 4.3. Today it hides what the user creates, and also their own claims unless the operation names its source, which it usually does not. The filter is on by default, so R8 would not be visible.
- **Dust:** still only for what `getPaymentSummary` sees as a payment to or from somebody else, but it compares the exact amounts (F13). It hides the transaction only if all of them are XLM and at most the threshold, as effects come in a different order than the envelope's amounts.

### 4.6 Live updates

No change. A fill has an effect, which already starts a history sync.

## 5. Failures and limits

- **Both endpoints are needed.** If all servers fail for one of them, the history does not update. Today it would, with estimated amounts.
- **Path payments no longer show estimates** in the history, since entries are only saved with their effects.
- **Requests.** One more per page, and none per path payment any more. Idle accounts cause none. A sync also asks for the server's latest ledger, and an older page that is short for its oldest one.
- **Very active traders.** The sampled ones had 200 fills within minutes to hours. An account with 2,000 a day that was closed for a month has to catch up on 60,000. That is about 600 requests and 60 MB before compression. Half of them ask for transactions and return next to nothing, which is not worth extra code. Each page is saved, so it continues after an interruption, but new entries only show at the end. Accepted, see decision 6.
- **Many fills hide payments.** 2 of 5 sampled accounts with open orders had 50 fills within about two days. Accepted, see decision 5. The history [groups them](group-trades-in-history.md) by now.

## 6. Tasks

Every push to `master` deploys the web app, so each task leaves it working. One PR per task.

| # | Task | Files | Needs |
|---|---|---|---|
| 1 | **Fake Horizon with trades.** One helper that adds a transaction with a given operation and the trades it causes. It changes balances and orders, and adds the `trade` effects of both sides (F6, F7). Orders still do not match on their own | `e2e/ledger.ts`, and `e2e/fake-horizon.ts` if needed | - |
| 2 | **Rules.** The page builder (4.2) and the amounts (4.3), as pure functions that are not used yet. The filter for claimable balances (4.5), which already works without the rest | new `history-page.ts`, `paymentSummary.ts`, `transaction.ts`, `AccountTransactions.tsx`, their tests | - |
| 3 | **Switch over.** New entries, database version 2, requests, hooks, rows, exact amounts in the dust filter, one server per page. Remove the old effects code and `until`. The fake Horizon sends `Latest-Ledger` only where the real one does (F14) | `horizon-client.ts`, `e2e/fake-horizon.ts`, `cache-db.ts`, `history-transaction.ts`, `history-sync.ts`, `history-store.ts`, `memory-history-store.ts`, `stellar-network.ts`, `_caches.ts`, `stellar-subscriptions.ts`, `useFilteredTransactions.ts`, `transaction.ts`, `AccountTransactions.tsx`, `TransactionList.tsx`, `i18n/locales/en/account.json`, tests | 1, 2 |

Task 3 is one PR because the saved format, the worker and the screen only work together.

## 7. Tests

Done when all of these exist, and `npm run test:unit`, `npm run test:e2e` and `npm run check` pass. Labels as in the [data layer tasks](offline-first-tasks/README.md#testing).

**Page builder** [unit]

- Each row of the coverage table, in both directions
- The effects of one transaction are split over two pages
- The effects come from a server that is behind, and the other way round
- One of the servers has a shorter history, or answers with a 404
- One transaction has more than 200 effects
- An older page from a server that has not got to the cursor yet
- `moreAvailable` for each reason that can end the covered part, above all a full page next to a server that is behind
- Random histories, page sizes, delays and failures: what is saved is always one unbroken part of the full history, and complete. Prints its seed on failure

**Amounts** [unit]

- Each row of the table in 4.3, including a fill and a path payment to the same account in one operation
- Payments to self, `account_created`, `M…` addresses, several fills in one transaction
- Creating and claiming a claimable balance, with the effects from F11

**Filters** [unit]

- Claimable balances: created or claimed by this account, with and without an operation source, and by another one
- Dust: the payment from F13 stays. A real dust payment is hidden, but a fill in the same transaction stays
- Dust: a sent path payment that delivers a little XLM to the account stays

**Database** [unit]

- The upgrade from version 1 removes the history and `historyEnd`, and keeps balances and orders

**App** [e2e]

| Test | Covers |
|---|---|
| An order is filled while its account is open. The row and its amounts appear within 5 s | R1, R2 |
| Orders are filled while the app is closed, between payments. After opening, all rows are there in order, also if the first server fails after one page | R3 |
| Offline after a restart, fills can be scrolled, also over several loads that each end with a fill | R4 |
| One transaction fills two orders, and another pays the account and fills its order | R5, R6 |
| An own order that is partly filled at once shows the traded amounts | R7 |
| A merged account shows its amount. Claimable balances are covered by unit tests, so the fake ledger does not need them | R8 |
| `/effects` fails: saved history stays, nothing new is saved. Once it works again, nothing is missing | R9 |
| A database of version 1 is upgraded, and older fills appear | R10 |

**Existing tests that change:** `saved-history.spec.ts` checks for estimates without effects, which is replaced by R9. It and `remove-account.spec.ts` open the database as version 1. `cache-db.test.ts` uses version 2 as "a newer version". `open-account.perf.spec.ts` must not get slower (A12).

## 8. Alternatives

| Option | Verdict |
|---|---|
| **`/accounts/{id}/effects`** | **Chosen.** Fast for every sampled account, and gives exact amounts for own transactions |
| `/accounts/{id}/trades` | Simpler paging, but slow or failing for busy accounts (F4), and only knows trades. A timeout also pauses the server for everything else in the app |
| Only effects from the live stream | Misses everything that happens while the app is closed |
| Fetch fills when the list is shown, without saving | Not available offline, and lost once the servers delete them |
| Save transactions and effects as two histories, merged when read | Needs no page builder and no clearing of saved history. But fills could then appear between rows that are already on screen, and each part needs its own range and end. It moves the complexity instead of removing it |

## 9. Decisions

Agreed on 2026-12-24:

1. Use `/effects`.
2. Clear the saved history once instead of migrating it (4.4).
3. No details screen for fills.
4. Filters never hide fills.
5. **One row per transaction and asset pair,** not grouped further. It is exact and simple, and grouping can be added on the screen later without changing saved data. [That is now done](group-trades-in-history.md).
6. **No limit for catching up,** for now. The alternative is to start over with the newest page once more than, say, 2,000 entries are missing. Older ones would then load on scroll, but saved history that no server has any more would be lost.

Added by the review on 2026-12-24:

7. **The filter for claimable balances no longer hides the user's own** (4.5). Without this, R8 would need a changed setting.
8. **No order matching in the fake Horizon** (task 1). Tests say which trades happen.

Added during task 2, and agreed on the same day:

9. **Ask for the latest ledger before each sync, and use one server per page** (4.2). Costs one small request per sync. Without it, history could get permanent holes on the real network.
