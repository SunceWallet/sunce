---
id: T01
title: Stop the endless history loop
status: todo
needs: [T00]
spec: ["3.1 (B1)", "8 (traps)"]
meets: [A7 in part]
---

## Goal

Opening an account whose transactions are mostly filtered out, or whose requests fail, stops asking for older pages.

## Files

- `src/Generic/hooks/useFilteredTransactions.ts`
- `src/Generic/hooks/stellar-subscriptions.ts`: only `useOlderTransactions`
- `src/Generic/hooks/util.ts`: only `useForceRerender`
- new: `src/Generic/lib/fetch-until.ts` and its test
- new: `e2e/history-loop.spec.ts`

## Do

1. `useOlderTransactions` returns the new transactions **and** whether older ones are available. `useFilteredTransactions` is its only caller.
2. Stop swallowing errors in its `catch`, which turns a failed request into an empty page.
3. Move the loop into a pure function: fetch pages until enough items pass the filter, history ends, or a request fails.
4. Do not start loading when no older transactions are available.
5. Fix `useForceRerender`: `counter++` returns the old value, so nothing re-renders.

## Done when

- [unit] The loop: enough items, end of history with too few items, an empty page, and a failed request. Each case asserts the exact number of page requests.
- [e2e] An account with 5 transactions sends at most 2 history requests in 10 s after opening. The B1 test in `harness.spec.ts` passes without `test.fail()`.
- [e2e] The same account with all servers in mode `{ status: 500 }`: at most 2 history requests in 10 s.
- [e2e] With 40 transactions, "load more" adds rows. If that request fails, no row is lost, and a second tap after the server is back adds them.

## Not here

Detecting the real end of history across servers (T05, T11).
