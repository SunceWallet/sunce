---
id: T03
title: Read the latest account effect correctly
status: done
needs: [T00]
spec: ["3.1 (B6)", "8 (traps)"]
meets: [A7 in part]
---

## Goal

Effect streams reconnect from the last seen effect, and starting the app never announces an old payment.

## Files

- `src/Workers/net-worker/stellar-network.ts`: only `fetchLatestAccountEffect`
- `src/App/components/DesktopNotifications.tsx`
- new: `src/App/lib/effect-notifications.ts` and its test
- new: `e2e/effects.spec.ts`

## Do

1. `fetchLatestAccountEffect` parses a page as one record. Return the first record of the page, or `null` if it is empty.
2. This has a side effect: the latest effect is now sent to subscribers at startup, and again whenever the subscription restarts. Notify only for effects that were created after the app started **and** have not been handled for that account yet. Put this rule in a pure function.

## Done when

- [unit] `fetchLatestAccountEffect` returns the first record of a page, and `null` for an empty page and for 404.
- [unit] The notification rule: an old effect at startup, a new effect, the same effect twice, two accounts.
- [e2e] For an account with earlier effects, the first stream request has that effect's paging token as `cursor`, not `now`.
- [e2e] With `window.Notification` replaced by a recorder: none in the first 5 s after start, exactly one after a new payment, and still one after the stream has reconnected.
