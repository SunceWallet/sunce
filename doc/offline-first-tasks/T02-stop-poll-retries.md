---
id: T02
title: Stop idle polls from multiplying
status: done
needs: []
spec: ["3.1 (B4)", "8 (traps)"]
meets: [A7 in part]
---

## Goal

A 60 s poll that finds nothing new makes one request, not six.

## Files

- `src/Workers/lib/subscription.ts`
- new: `src/Workers/lib/subscription.test.ts`

## Do

In `fetchAndApplyUpdate`, retry on "no change" only when the call was triggered by a streamed update. The interval poll never retries. Pass this as an explicit flag, because a streamed update can itself be `null`.

Keep the retries for streamed updates: they cover servers that are behind.

## Done when

- [unit] With fake timers, a poll with no change calls `fetchUpdate` exactly once.
- [unit] A streamed update with no change retries exactly 5 times. If the third attempt has the change, it is emitted once and retrying stops.
- [unit] A streamed `null` update still retries, and a poll with a change emits it.

## Not here

Replacing the polls (T15).
