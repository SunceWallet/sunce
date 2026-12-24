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

## Do

1. One line, using `useAccountStatus`: nothing while data is confirmed, "Updating…" while checking, and "Offline · updated 5 min ago" or "Not updated since …" otherwise. On the account list, show the oldest age.
2. Announce changes politely to screen readers (`role="status"`).
3. With no cached data and no network, show an empty state with a retry button instead of a spinner. T04 provides the retry.
4. The red connection error toast repeats the same message. Do not show it for Horizon while this line is visible.

## Done when

- Unit tests cover the text for each state. The story shows all of them.
- In the running app, blocking and unblocking requests moves through the states without flicker.
