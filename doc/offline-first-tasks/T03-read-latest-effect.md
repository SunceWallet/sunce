---
id: T03
title: Read the latest account effect correctly
status: todo
needs: []
spec: ["3.1 (B6)", "8 (traps)"]
meets: [A7 in part]
---

## Goal

Effect streams reconnect from the last seen effect, and starting the app never announces an old payment.

## Files

- `src/Workers/net-worker/stellar-network.ts`: only `fetchLatestAccountEffect`
- `src/App/components/DesktopNotifications.tsx`
- new: `src/App/lib/effect-notifications.ts` and its test

## Do

1. `fetchLatestAccountEffect` parses a page as one record. Return the first record of the page, or `null` if it is empty.
2. This has a side effect: the latest effect is now sent to subscribers at startup, and again whenever the subscription restarts. Notify only for effects that were created after the app started **and** have not been handled for that account yet. Put this rule in a pure function.

## Done when

- Unit tests cover the notification rule: old effect at startup, new effect, the same effect twice, two accounts.
- In the running app, the effects stream URL has a real cursor after the first load, not `now`.
- Starting the app shows no notification for past payments or trades.
