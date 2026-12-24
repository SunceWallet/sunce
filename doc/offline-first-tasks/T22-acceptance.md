---
id: T22
title: Full acceptance check
status: todo
needs: [T16, T21]
spec: ["2", "8 (testing)"]
meets: [A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12]
---

## Goal

Every acceptance criterion in the spec is checked against the finished app. No new features here: file what fails as a new task.

## Do

Run the four scenarios (online, offline start, all requests failing, one server down) on the web build and one packaged Electron build. Run A1, A2, A8 and A9 on an iOS and an Android device, too.

| # | Result | Evidence |
|---|---|---|
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
| A7 | | |
| A8 | | |
| A9 | | |
| A10 | | |
| A11 | | |
| A12 | | |

Also check that upgrading from the last release keeps keys, settings and saved addresses.

## Done when

The table is filled in and committed, and the spec's status line says what is implemented.
