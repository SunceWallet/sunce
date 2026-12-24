---
id: T22
title: Full acceptance check
status: done
needs: [T08, T16, T21]
spec: ["2", "8 (testing)"]
meets: [A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12]
---

## Goal

Every acceptance criterion in the spec has an automated test against the finished app. No new features here: file what fails as a new task. Phones are checked in H02.

## Files

- new: `e2e/acceptance.spec.ts`, `e2e/live.spec.ts`

## Do

1. Write one test per criterion, named after it ("A1 …"), going through whole user journeys instead of repeating the tests of single tasks. A8 and A12 are tagged `@perf`.
2. Run the four scenarios (online, offline start, all servers failing, one server down) in Chromium, and the offline start in Electron, too.
3. The fake servers can be wrong about Horizon. `live.spec.ts` compares with the real ones, read-only and tagged `@live`: opens a public mainnet account as watch-only data in a temporary profile, scrolls back 200 transactions, and compares the hashes with a direct Horizon query. It also repeats the three LOBSTR requests from spec 3.2.
4. Upgrade: start the last released web build with accounts, settings and saved addresses, then the new build with the same profile.

## Done when

- [e2e] A1–A7 and A9–A11 each have a passing test with the criterion in its name.
- [perf] A8 and A12 pass. The medians are in the PR.
- [e2e] The upgrade test finds all accounts, settings and saved addresses, and no `caches.*` data that breaks the app.
- [live] `npm run test:live` passes once. The date and output are in the PR.
- [check] The spec's status line says what is implemented.
