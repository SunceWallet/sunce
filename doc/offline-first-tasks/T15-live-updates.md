---
id: T15
title: Cheaper live updates
status: todo
needs: [T12]
spec: ["6.7", "7"]
meets: [A7]
---

## Goal

Only the account on screen has a stream. All accounts are checked once a minute, with one request each.

## Files

- `src/Workers/net-worker/stellar-network.ts`: subscriptions, issued assets
- `src/Workers/lib/subscription.ts`
- `src/Account/components/AccountView.tsx` or the account page around it
- new: `src/Workers/lib/account-checks.ts` and its test

## Contract

```ts
// Worker functions
/** Which account has a stream. null: none */
export function setVisibleAccount(testnet: boolean, accountID: string | null): void
/** After each successful check, changed or not, and after each successful account fetch */
export function subscribeToAccountChecks(): Observable<{ testnet: boolean; accountID: string; checkedAt: number }>
```

`subscribeToAccountEffects` keeps its signature. It now emits effects found by the minute check, and by the stream for the visible account.

## Do

1. The minute check compares the latest effect with the last one seen. It replaces the separate 60 s polls of account data and open orders. The order book keeps its own.
2. A new effect triggers one refresh each of account, transactions and orders. If the server has not caught up, retry as in T02.
3. Refresh account and orders when an account becomes visible, on `online`, on `app:resume`, and every 10 minutes while visible.
4. Fetch issued assets at most once an hour, and after a transaction of the account itself. Today they are fetched with every account update.
5. An account that does not exist yet must still be noticed once it is created.
6. Spread the checks of many accounts over the minute.

## Done when

- Unit tests with fake timers cover the check schedule, and one refresh per new effect.
- In the running app, an idle open account makes at most 2 requests per minute, plus stream reconnects. Another account makes 1.
- A payment to the open account appears within seconds. One to another account, and its desktop notification, within about a minute.
