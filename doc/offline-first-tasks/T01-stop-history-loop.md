---
id: T01
title: Stop the endless history loop
status: todo
needs: []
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

## Do

1. `useOlderTransactions` returns the new transactions **and** whether older ones are available. `useFilteredTransactions` is its only caller.
2. Stop swallowing errors in its `catch`, which turns a failed request into an empty page.
3. Move the loop into a pure function: fetch pages until enough items pass the filter, history ends, or a request fails.
4. Do not start loading when no older transactions are available.
5. Fix `useForceRerender`: `counter++` returns the old value, so nothing re-renders.

## Done when

- Unit tests cover: enough items, end of history with too few items, an empty page, and a failed request. Each makes a bounded number of requests.
- In the running app, an account with under 15 visible transactions sends no repeated history requests over 20 s, both online and with requests blocked.
- "Load more" still works, and works again after a failure.

## Not here

Detecting the real end of history across servers (T05, T11).
