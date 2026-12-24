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

- `npm test` passes, and no direct `fetch` to Horizon is left in `stellar-network.ts` except in `probeHorizonServer`.
- In the running app: with `horizon.stellar.org` blocked, balances and history load. Started offline, balances appear after the network returns.
- With an empty cache, opening an account is no slower than `master` before this task. Measure both on the same machine and put the numbers in the PR. Adjust the request limit if needed.
- With "custom server only", no request goes to another Horizon server, including at startup.
