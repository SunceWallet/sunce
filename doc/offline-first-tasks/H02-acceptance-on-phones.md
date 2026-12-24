---
id: H02
title: Acceptance check on phones
status: todo
needs: [H01, T22]
spec: ["2"]
meets: [A1, A2, A8, A9]
human: true
---

## Goal

Confirm on real phones what the automated tests cannot: aeroplane mode, the system suspending the app, and speed on a phone.

## Do

Install the release build over the previous release, with a mainnet and a testnet account. Submit only from the testnet account.

| # | Step | Expected | iOS | Android |
|---|---|---|---|---|
| 1 | Update from the previous release | Accounts, settings and saved addresses are still there | | |
| 2 | Open an account, force-quit, switch on aeroplane mode, open the app | Balances, orders and history show with their age. Send is disabled | | |
| 3 | Switch off aeroplane mode, touch nothing | Everything refreshes within a minute | | |
| 4 | Film a start with saved data | Balances appear together with the account names, with no visible gap | | |
| 5 | Leave the app in the background for 10 minutes, then return | Data refreshes, and send works after that | | |
| 6 | Send a testnet payment, and switch on aeroplane mode right after confirming | "Checking…" is shown. After reconnecting, the real result | | |
| 7 | The same, but force-quit while it is checking | After reopening, the real result | | |

## Done when

- [human] Every cell says PASS or FAIL, with a note for each FAIL.
- Each FAIL is filed as a new task.
