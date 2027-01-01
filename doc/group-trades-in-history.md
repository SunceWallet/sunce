# Grouping order trades in the transaction history

Status: approved on 2026-12-25 and revised the same day after a second review. Done. For [SunceWallet/sunce#417](https://github.com/SunceWallet/sunce/issues/417).
Written against `dc7692b3`. Builds on [trades in the transaction history](trades-in-history.md), called "the trades spec" below, and changes its decision 5.

**Changed since,** for [SunceWallet/sunce#270](https://github.com/SunceWallet/sunce/issues/270): the history has a heading with the date above each day. So a group of an earlier day shows the time of its newest fill, no longer the date.

## 1. Summary

**Problem.** Each transaction that fills an open order gets its own "Order trade" row. An order that is filled in many small parts can push everything else out of the history.

**Proposal.** In each unbroken run of fills, show one row per asset pair and day, with the sums and the number of trades. Tapping it shows the single fills, each with its time and price. This happens on the screen only, so the saved data does not change. Some accounts load more of it at once, see F7.

**Difference to the issue.** The issue asks to collapse adjacent fills of the same order. That does nothing if two orders are filled in turn, see F2.

### Terms

- **Fill:** one "Order trade" row of today, which is what one transaction traded of one asset pair with the account's orders. The screen calls it a trade.
- **Run:** fills that follow each other in the list, with no other visible row between them.
- **Pair:** sold and bought asset, in that direction. A→B and B→A are two pairs.

## 2. Requirements

| # | Given | When | Then |
|---|---|---|---|
| G1 | A run has several fills of one pair on one day | The history shows | They are one row with both sums, the number of trades, and the time of the newest one. From earlier days it is the date instead |
| G2 | Fills of two pairs alternate within a run | - | One row per pair |
| G3 | A payment or an own transaction is between two fills | - | They are not grouped. If a filter hides that transaction, they are |
| G4 | A run goes over midnight | - | One row per pair for each day, in the time zone of the device |
| G5 | The account sold A for B, and also B for A | - | Two rows. They are not netted |
| G6 | A grouped row is shown | The user taps it, or uses the keyboard | The single fills appear below it, each with its time of day, price and amounts. The same action hides them |
| G7 | A fill has no other one to go with | - | It looks as it does today, and cannot be expanded |
| G8 | A group is expanded or collapsed | A new fill, a payment or an own transaction arrives, or older history loads | It stays that way, and its sums and number are updated |
| G9 | The last group takes in all fills of a load | The user stays at the end of the list | Older history keeps loading without scrolling up first, up to the limit in G11 |
| G10 | Older history that is not loaded yet could add to a group | - | It shows "37+ trades" instead of "37 trades" |
| G11 | The end of the list stays in view, however much is loaded | - | After 20 loads in a row it stops. "Load more" is there to go on |

All criteria of the trades spec still hold. R2, R5 and R6 of it are about single fills, which can now be inside a group.

### Non-goals

- Hiding small fills, or a setting for them
- An average price on the row
- A details screen for fills, as in the trades spec
- Changes to desktop notifications, to saved data, or to how history is requested

## 3. Findings

Measured on mainnet on 2026-12-25, on `horizon.stellar.org`: 60 accounts with recent EURMTL offers, each with up to 200 transactions and 600 effects. 47 of them had fills, 7,254 in total. The sample leans towards active traders, so it shows what happens, not how often.

| # | Finding | Evidence |
|---|---|---|
| F1 | Some histories are mostly fills | More than half of the rows for 14 of 47 accounts. For most of the others, grouping changes little |
| F2 | Fills of the same order are often not adjacent | One account had 594 fills of two orders in turn. Grouping only adjacent ones removes none of its rows |
| F3 | Grouping per order or per pair makes little difference | 28 of 405 groups per pair had fills of more than one order |
| F4 | Without a limit, a group can cover weeks | The longest ones covered 32.6 and 26.6 days. Splitting by day costs few rows |
| F5 | Groups can be large | Up to 459 fills |

How many rows each rule removes, for the 14 accounts of F1:

| Rule | Median | Worst account |
|---|---|---|
| Adjacent fills of the same order (the issue) | 81% | 0% |
| Same order, within a run | 84% | 41% |
| Same pair, within a run | 85% | 45% |
| **Same pair and day, within a run** | **85%** | **38%** |

The counts are from before the app's filters, and with days in UTC. Fills in transactions that Horizon also lists for the account were left out.

**Second sample,** taken the same day for the review: the 60 accounts whose EURMTL offers changed last, again with up to 200 transactions and 600 effects each. 53 of them had fills.

| # | Finding | Evidence |
|---|---|---|
| F6 | The benefit depends on the sample | 19 of 53 accounts were mostly fills. For those, the proposed rule removes 68% of the rows (median), and 35% for the worst account. Without the split by day it is 69% and 45% |
| F7 | Some accounts load more when they are opened | To get more than 10 rows, 9 of 53 need more than the 15 entries of today. The most was 240 |

**Third sample,** taken the same day for the second review, in the same way as the second one. 53 of 60 accounts had fills, 8,517 in total, and 19 were mostly fills. It confirms F6 and F7.

| # | Finding | Evidence |
|---|---|---|
| F8 | Grouping per pair and day without the runs removes hardly more | 70% of the rows (median) instead of 68%, for the 19 accounts |
| F9 | Prices within a group hardly differ | By more than 1% in 6 of 489 groups |
| F10 | The relative time does not tell days apart | `HumanTime` says "1 day ago" for anything from 24 to 48 hours, and "1 month ago" from day 30 to 59 |

All samples end at 600 effects per account, so they say nothing about busier ones.

## 4. Design

### 4.1 Grouping

A pure function takes the rows, newest first, and returns rows and groups:

1. Any row that is not a fill ends the run.
2. Within a run, fills with the same day, sold asset and bought asset form a group. The day comes from `created_at`, in local time.
3. A group takes the place of its newest fill. So fills only move past other fills, never past a payment or an own transaction.
4. A group of one stays a plain row.

Sums use `big.js`. The number of trades is the number of fills in the group.

**Where:** inside `TransactionList`, after the filters. The list still gets the ungrouped rows, which the rest of it needs:

- **"Load more" keeps watching the oldest ungrouped row.** It only starts again when `oldestRowKey` changes. The key of the last row on the screen is not enough: if a load only adds fills to another group of the same run, it would not change, and scrolling would stop (G9).
- `fetchUntil` keeps counting single fills.

**Limit** (G11): `LoadMoreTransactionsListItem` counts the loads that its observer starts, in a ref. After 20 it starts no more. The count goes back to 0 when the row is out of view, or when the button is pressed. 20 loads are about 300 entries, and the most that an account in the samples needed was 240 (F7). Without a limit, an account with 2,000 fills a day could need 10,000 of them for 10 rows, just by being opened.

### 4.2 Expanded state

- **Expanded state** is a `useState` in `TransactionList`, with the keys of fills. A group is expanded if one of its fills is in there. Expanding adds the key of its newest fill, and collapsing removes the keys of all its fills. So it does not matter what arrives around the group, or at which end it grows (G8).
- **React key:** that of the group's oldest fill. It stays the same when new fills arrive, so the row keeps the keyboard focus. The expanded fills are inside the same fragment as their group, so that keys cannot clash.
- **Animation:** groups have none, so `animate` is false for them. `EntryAnimation` creates its children again when a row gets older than 10 s, which would lose the focus.

### 4.3 Screen

A group from today, one from an earlier day, and the same one expanded:

```
⇄  Order trade  ⌄                              - 412 XLM
   37 trades | 5 minutes ago                  49.75 USDC

⇄  Order trade  ⌄                              - 412 XLM
   4 trades | 23 Dec                          49.75 USDC

⇄  Order trade  ⌃                              - 412 XLM
   4 trades | 23 Dec                          49.75 USDC
      18:42                                    - 120 XLM
      1 USDC = 8.2816 XLM                     14.49 USDC
      16:05                                     - 30 XLM
      1 USDC = 8.2873 XLM                      3.62 USDC
      …
```

- Same icon, title and amounts as a single fill. It is a button with `aria-expanded`.
- The expanded fills are indented, without icon and title. Otherwise they would look like rows of their own, and nothing would show where the group ends.
- **Time of a group:** relative for today, as on all other rows. Otherwise the date, as the relative time would make the groups of several days look the same (F10). With the year if it is not the current one.
- **Time of an expanded fill:** always the time of day, as a group is within one day.
- Dates and times use `toLocaleString` with the locale of the device, like the rest of the app. They need no translation.
- **Price of an expanded fill:** per unit of the asset that is not XLM, as in the list of open orders (`getOfferAction` in `src/Trading/lib/offer.ts`). If XLM was sold, it is "1 {bought} = {sold / bought} XLM", otherwise "1 {sold} = {bought / sold} {bought}". It is calculated from the exact amounts with `big.js`, and shown with up to 4 decimals, or 5 significant digits if it is below 1. If one of the amounts is zero, there is none.
- The expanded fills are plain rows of the same list, rendered only while expanded. Without a `Collapse` around them, the rounded corners from `:last-child` stay right.
- **"37+ trades"** (G10) if older history is available, and the group is in the last run and has the same day as its oldest fill. That can be several groups, one for each pair.
- **New string** for the number of trades, in all 7 languages. `count` selects the plural form, and the number to show is passed separately because of the "+". A group has at least two trades, so English, German, Spanish and Italian only need `_other`. Serbian also needs `_one` and `_few`, and Russian `_one`, `_few` and `_many`, as `_one` is also for 21 and 31.

## 5. Limits

- **The sums of the last groups grow while older fills load.** They only cover what is loaded, which the "+" shows. Splitting by day keeps this short.
- **An expanded group collapses when the whole list is replaced,** which `fetchNewerHistory` does if more than 15 entries are new. None of its fills are in the list then.
- **A group can mix orders with different prices** (F3). Its amounts then give a blended rate. The expanded fills show the price of each. That is rarely far off (F9). If one transaction filled several orders, its price is a blended one too.
- **Large groups need many loads.** The list reads 15 entries at a time, so a group of 459 takes about 31 of them. Most only read from the device: a request gets up to 200 effects, so the network is asked for about 3 pages. After 20 loads in a row, "Load more" has to be pressed (G11).
- **Opening an account can load more than today,** until the rows fill the screen (F7) or the limit is reached (G11). Accepted.
- **Dates next to relative times.** A group says "23 Dec" while the payment below it says "2 days ago". Dates on all older rows would be a change of its own.
- **Fills between many own transactions stay apart.** The worst accounts in the samples still keep 62% and 65% of their rows.

## 6. Task

One PR, as none of the parts is useful alone.

| Part | Files |
|---|---|
| Grouping function, price of a fill, and their unit tests | new file in `src/Account/lib/` |
| Grouped row, expanded state, and the limit for loading | `src/Account/components/TransactionList.tsx` |
| Number of trades | `i18n/locales/*/account.json` |
| Tests | `e2e/trades.spec.ts` |

**Unit tests:** each step of 4.1, G2 to G5, G10 with two pairs in the last run, sums without rounding errors, and one transaction that filled two pairs. The key stays the same when newer fills are added. Set the time zone for G4. Prices: XLM sold, XLM bought, no XLM, below 1, and an amount of zero.

**End-to-end tests:**

- A group is expanded and collapsed (G6), and stays expanded when a fill and then a payment arrive (G8)
- The expanded fills show their time of day and price, and a group from an earlier day shows its date. The fake ledger only adds transactions for now, so set the clock of the page two days ahead
- About 40 fills of one pair, which is several loads, with a payment before them: the payment appears without scrolling up (G9)
- About 400 fills of one pair, with a payment before them: loading stops by itself, and the payment appears after "Load more" (G11)

**Existing tests that change** in `e2e/trades.spec.ts`: "R1, R2" expects two rows for two fills of one order, and "R5, R6" has fills of the same pair in two transactions in a row. Both now give one group. They should expand it, so that they still check the single fills. The helpers `orderRows` and `rows` find rows by the title "Order trade", which expanded fills do not have, and `orderRows` expects a list item, while a group is a button. `rows` would also take the price of an expanded fill for an amount.

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **Same pair and day, within a run** | **Chosen.** Also works for alternating orders, and keeps the order of events |
| Same pair and day, without runs | Simpler to explain, but fills would move past payments, against R3 of the trades spec. Removes hardly more (F8) |
| Adjacent fills of the same order | What the issue asks for. Removes nothing in the worst case (F2) |
| Same order, within a run | Close to the proposal, and never mixes prices. But fills are already summed per pair within a transaction, so that would have to change too |
| One row per order in the whole history | Removes hardly more, 86%. Rows would move as orders are filled, and the sums would be wrong until all of the history is loaded |
| A setting that hides fills | Balances would change without a visible reason again, which the trades spec set out to fix |
| A separate screen for trades, instead of rows in the history | Balances would change without a visible reason again. It would need grouping as well. Fills have no index, so an account with few of them would have to read much of its history to fill one screen. The Orders tab would be the place for it, but its link on the account page is only there while orders are open. Could be added later, for example for totals per order |

## 8. Decisions

Agreed on 2026-12-25:

1. **Per pair, not per order.**
2. **Split by day.**
3. **Only the newest fill's time on the row,** not the range. The day limits how far it can be off.

Added by the review on 2026-12-25:

4. **The number of trades is spelled out,** as "37 trades". "Order trade (37)" needs no translation, but could be read as the number of an order.
5. **"37+ trades"** while older fills may be missing.
6. ~~Expanded state in the row.~~ Replaced by decision 8.
7. **No separate screen for trades.**

Added by the second review on 2026-12-25:

8. **Expanded state in the list, as keys of fills.** In the row, it would depend on what is right above the run. A payment would collapse the group, and together with new fills of the same pair it would even expand the wrong one.
9. **Dates on groups from earlier days, and the time of day and price on expanded fills.** Otherwise the daily groups look the same, and the single fills tell little more than their group.
10. **No average price on the group,** although it would rarely mislead (F9). Can be added if somebody asks.
11. **At most 20 loads in a row without the user.** The size of a load stays at 15, as several existing tests rely on it.
