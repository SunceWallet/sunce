---
id: T19
title: Status line and offline states
status: todo
needs: [T18]
spec: ["6.8", "9 (stale balances)"]
meets: [A1, A4]
---

## Goal

The user always sees whether data is current, and how old it is if not.

## Files

- `src/App/components/AccountListView.tsx`, `src/Account/components/AccountView.tsx`
- `src/Toasts/components/ConnectionErrorListener.tsx`
- `i18n/locales/en/*.json`
- new: `src/Generic/components/DataStatus.tsx`, its story, and a tested pure function that picks the text
- new: `e2e/data-status.spec.ts`

## Do

1. One line, using `useAccountStatus`: nothing while data is confirmed, "Updating…" while checking, and "Offline · updated 5 min ago" or "Not updated since …" otherwise. On the account list, show the oldest age.
2. Announce changes politely to screen readers (`role="status"`).
3. With no cached data and no network, show an empty state with a retry button instead of a spinner. T04 provides the retry.
4. The red connection error toast repeats the same message. Do not show it for Horizon while this line is visible.

## Done when

- [unit] The text for each state and for ages of 30 s, 5 min, 3 h and 2 days, and the oldest age for several accounts.
- [check] `npm run storybook:build` passes with a story for every state.
- [e2e] A `MutationObserver` records the line while servers go down, the page clock moves on 5 minutes, and servers come back. The recorded texts are exactly the expected sequence, with no state shown twice in a row or for less than 300 ms.
- [e2e] The line has `role="status"`, and no Horizon error toast appears during the test.
- [e2e] With nothing cached and all servers down, there is an empty state with a retry button and no spinner after 15 s. The button works once the servers are up.
