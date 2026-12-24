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
- new: `e2e/live-updates.spec.ts`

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

- [unit] With fake timers: one check per account per minute, spread out, one refresh each per new effect, none without one, a refresh every 10 minutes for the visible account only, and issued assets at most once an hour.
- [e2e] One open and two other accounts, idle: in 60 s after settling, at most 2 requests for the open one, not counting streams, 1 for each other, and streams only for the open one. This test takes over a minute, so tag it `@slow`. It runs in CI, in parallel with the rest.
- [e2e] A payment to the open account shows within 5 s. One to another account shows, with its notification, within 70 s. Tag the second `@slow` as well.
- [e2e] Switching accounts closes the old stream and opens the new one. An `app:resume` message refreshes the open account at once.
- [e2e] An account that does not exist yet shows its balance after it is created.
