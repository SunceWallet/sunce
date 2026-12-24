# Offline-first data layer: tasks

Tasks for the [spec](../offline-first-data-layer.md), split so that several agents can work at once. The spec says what and why, a task says who changes what. If they disagree, stop and fix the document first.

## Order

A task can start when everything in "Needs" is on `master`. Tasks in the same wave do not wait for each other.

| Wave | Task | Spec step | Needs |
|---|---|---|---|
| 1 | [T01 Stop the endless history loop](T01-stop-history-loop.md) | 1 | - |
| 1 | [T02 Stop idle polls from multiplying](T02-stop-poll-retries.md) | 1 | - |
| 1 | [T03 Read the latest account effect correctly](T03-read-latest-effect.md) | 1 | - |
| 1 | [T04 Recover from failed loads without a reload](T04-recover-from-failed-loads.md) | 2 | - |
| 1 | [T05 Horizon client core](T05-horizon-client-core.md) | 2 | - |
| 1 | [T06 Submission outcome rules and storage](T06-submission-rules.md) | 3 | - |
| 1 | [T07 Cache database module](T07-cache-database.md) | 4 | - |
| 1 | [T08 Check IndexedDB on every platform](T08-check-indexeddb-platforms.md) (needs a person with devices) | 4 | - |
| 2 | [T09 Send all worker requests through the client](T09-use-client-for-requests.md) | 2 | T01, T03, T04, T05 |
| 2 | [T10 Delete cached data with the account](T10-remove-account-data.md) | 4 | T07 |
| 2 | [T11 History sync engine](T11-history-sync-engine.md) | 5 | T05, T07 |
| 3 | [T12 Let streams change servers](T12-streams-through-client.md) | 2 | T02, T09 |
| 3 | [T13 Remove direct Horizon access from the UI](T13-remove-horizon-server-from-ui.md) | 2 | T09 |
| 3 | [T14 Submit and check transactions in the worker](T14-submission-worker.md) | 3 | T06, T09 |
| 4 | [T15 Cheaper live updates](T15-live-updates.md) | 2 | T12 |
| 4 | [T16 Show the real outcome of a submission](T16-submission-ui.md) | 3 | T13, T14 |
| 5 | [T17 Save balances and orders](T17-save-snapshots.md) | 4 | T07, T08, T15 |
| 5 | [T18 Build transactions only from confirmed data](T18-confirmed-data.md) | 4 | T13, T15 |
| 6 | [T19 Status line and offline states](T19-status-line.md) | 4 | T18 |
| 7 | [T20 Show saved balances and orders at startup](T20-show-saved-data-first.md) | 4 | T10, T17, T18, T19 |
| 8 | [T21 Show and sync saved history](T21-saved-history.md) | 5 | T11, T20 |
| 9 | [T22 Full acceptance check](T22-acceptance.md) | all | T16, T21 |

The longest chain is T05 → T09 → T12 → T15 → T18 → T19 → T20 → T21 → T22. Start T05 first, and do not let T09 wait.

## Rules

**`master` deploys the web app on every push.** So each task must leave the app working and safe on its own, with no half-finished behaviour visible to users.

1. **Claim** a task by pushing its branch, named after its file: `offline/T05-horizon-client-core`. Check first that it does not exist: `git ls-remote --heads origin 'offline/*'`. The branch is the claim, so nobody edits a shared list.
2. **Work in your own checkout or worktree,** branched from the latest `master`.
3. **Read** the task, its spec sections and the task files that own the contracts you use. `AGENTS.md` applies.
4. **Stay within the listed files.** Changing others is fine when the compiler requires it, but say so in the PR. If the task turns out to need a different design, stop and say so.
5. **Contracts are fixed.** Others build on them before your code exists. To change one, update its task file in a separate PR first.
6. **Finish** with `npm test` and every "Done when" item, with evidence in the PR: test names, request counts, timings. "Not checked" is a valid answer, a guess is not.
7. **Set `status: done`** in the task file, in the same PR. One task per PR, target `master`.

Line numbers in the spec are from `440723e9` and will drift. Search by function name.

## Shared files

Tasks that may run at the same time and touch the same file:

| File | Tasks | Who changes what |
|---|---|---|
| `Workers/net-worker/stellar-network.ts` | T12, T16 | T12 the subscriptions, T16 removes `submitTransaction` |
| | T15, T16 | T15 the subscriptions, T16 removes `submitTransaction` |
| | T17, T16 | T17 the account and offer fetches, T16 removes `submitTransaction` |
| | T21, T16 | T21 the transaction subscription and effects, T16 removes `submitTransaction` |
| `Workers/net-worker.ts` | T14, T21 | Both add exports |
| `App/contexts/accounts.tsx` | T10, T17 | T10 only `deleteAccount`. The second to merge rebases |
| `i18n/locales/en/*.json` | T04, T16, T18, T19 | Add keys, do not reorder |

## Testing without a DOM

Tests run in Node. Put rules in pure functions and test those. For checks "in the running app", use the web build and block requests in the browser's developer tools.

Use testnet accounts for anything that submits a transaction. Never put secret keys in the repository, a PR or a log.
