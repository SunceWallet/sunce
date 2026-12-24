---
id: T09
title: Send all worker requests through the client
status: todo
needs: [T01, T03, T04, T05]
spec: ["6.1", "6.4 (cache keys)", "3.1 (B2, B3, B5)"]
meets: [A2, A3, A12]
---

## Goal

Every Horizon request made by the net worker fails over between servers, and an offline start recovers.

**This is the widest task. Merge it quickly: most later tasks build on its signatures.**

## Files

- `src/Workers/net-worker/stellar-network.ts`, `src/Workers/net-worker/optimistic-updates/*`, `src/Workers/lib/optimistic-updates.ts`
- `src/App/contexts/stellar.tsx`, `src/Generic/hooks/stellar.ts`, `src/Generic/hooks/stellar-subscriptions.ts`, `src/Generic/hooks/_caches.ts` (cache keys)
- callers: `src/Generic/lib/transaction.ts`, `src/Generic/lib/third-party-security.ts`, `src/Transaction/components/TransactionSender.tsx`, `src/Trading/lib/swap.ts`, `src/Trading/components/SwapForm.tsx`, `src/TransferService/hooks/useWithdrawalState.ts`, `src/App/components/DesktopNotifications.tsx`, `src/Account/components/AccountTransactions.tsx`, `src/Account/components/FriendbotButton.tsx`
- new: `e2e/failover.spec.ts`, `e2e/open-account.perf.spec.ts`

## Contract

- Exported worker functions take `testnet: boolean` where they take `horizonURL` or `horizonURLs` today. Exception: `probeHorizonServer` checks one given URL.
- New worker function: `configureHorizon(servers: HorizonServers)`.
- Cache selectors in `_caches.ts` become `[testnet, accountID]` and `[testnet, selling, buying]`.
- `requiresRemoteSignatures` and `isThirdPartyProtected` take `testnet` instead of `horizon`. `createTransaction` uses `walletAccount.testnet` and ignores `horizon`, which T13 removes.

## Do

1. Replace each `fetchQueue.add(() => fetch(…))` with `horizonClient.request`. Pass the paging cursor for history requests, so the history rule applies. Remove `getRandomURL`, the queues and `checkHorizonOrFailover`.
2. `fetchAccountTransactions` treats a short page as the end only if `isEndOfHistory` says so. Today `emptyOn410` hides the difference.
3. `StellarProvider` calls `configureHorizon` once settings are loaded (`settings.initialized`) and when they change, never before: with "custom server only", no other server may be contacted. Nothing may depend on `navigator.onLine`.
4. `useHorizonURLs` no longer suspends. Remove it where `testnet` is enough. `useHorizon` stays until T13 and uses the first configured server.
5. Reset subscriptions and caches only when the servers really change, not on the first configuration.
6. Key predicted updates by network instead of server URL.
7. Until T12, streams use the preferred server. Submission keeps its current behaviour, on the preferred server.

## Done when

- [check] `npm run check` passes. `grep -n "fetch(" src/Workers/net-worker/stellar-network.ts` finds only `probeHorizonServer`, and `grep -rn checkHorizonOrFailover src` nothing.
- [e2e] With `sdf` in each of the modes `down`, `hang` and `{ status: 429 }`: balance and history show, with no error text. The B2 test in `harness.spec.ts` already passes since T04, but only after an error and a retry.
- [e2e] Started with all servers down, the balance appears within 10 s after they come up.
- [e2e] With history reaching further back on `sdf` than on `lobstr`, and `sdf` and `stellarx` failing while scrolling: the list never claims to be complete. After they return, the rest loads.
- [e2e] With "custom server only" and saved settings, no fake default server gets any request in 10 s, including at startup.
- [e2e] A trustline added while `sdf` fails right after the submission shows up, and stays after the next refresh.
- [perf] Time from opening an account until its history is shown, with 100 ms latency: the median is at most 10% above the one on `master` before this task, measured on the same machine. Both numbers are in the PR.
