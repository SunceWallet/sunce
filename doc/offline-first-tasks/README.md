# Offline-first data layer: tasks

Tasks for the [spec](../offline-first-data-layer.md), split so that several agents can work at once. The spec says what and why, a task says who changes what. If they disagree, stop and fix the document first.

## Order

A task can start when everything in "Needs" is on `master`. Tasks in the same wave do not wait for each other.

| Wave | Task | Spec step | Needs | Status |
|---|---|---|---|---|
| 1 | [T00 Test harness with fake Horizon servers](T00-test-harness.md) | all | - | done |
| 1 | [T02 Stop idle polls from multiplying](T02-stop-poll-retries.md) | 1 | - | done |
| 1 | [T05 Horizon client core](T05-horizon-client-core.md) | 2 | - | done |
| 1 | [T06 Submission outcome rules and storage](T06-submission-rules.md) | 3 | - | done |
| 1 | [T07 Cache database module](T07-cache-database.md) | 4 | - | done |
| 2 | [T01 Stop the endless history loop](T01-stop-history-loop.md) | 1 | T00 | done |
| 2 | [T03 Read the latest account effect correctly](T03-read-latest-effect.md) | 1 | T00 | done |
| 2 | [T04 Recover from failed loads without a reload](T04-recover-from-failed-loads.md) | 2 | T00 | done |
| 2 | [T08 Check IndexedDB in browsers and Electron](T08-check-indexeddb-platforms.md) | 4 | T00 | done |
| 2 | [T10 Delete cached data with the account](T10-remove-account-data.md) | 4 | T00, T07 | done |
| 2 | [T11 History sync engine](T11-history-sync-engine.md) | 5 | T05, T07 | done |
| 3 | [T09 Send all worker requests through the client](T09-use-client-for-requests.md) | 2 | T01, T03, T04, T05 | done |
| 4 | [T12 Let streams change servers](T12-streams-through-client.md) | 2 | T02, T09 | done |
| 4 | [T13 Remove direct Horizon access from the UI](T13-remove-horizon-server-from-ui.md) | 2 | T09 | done |
| 4 | [T14 Submit and check transactions in the worker](T14-submission-worker.md) | 3 | T06, T09 | done |
| 5 | [T15 Cheaper live updates](T15-live-updates.md) | 2 | T12 | done |
| 5 | [T16 Show the real outcome of a submission](T16-submission-ui.md) | 3 | T13, T14 | done |
| 6 | [T17 Save balances and orders](T17-save-snapshots.md) | 4 | T07, T08, T15 | done |
| 6 | [T18 Build transactions only from confirmed data](T18-confirmed-data.md) | 4 | T13, T15 | done |
| 7 | [T19 Status line and offline states](T19-status-line.md) | 4 | T18 | done |
| 8 | [T20 Show saved balances and orders at startup](T20-show-saved-data-first.md) | 4 | T10, T17, T18, T19 | done |
| 9 | [T21 Show and sync saved history](T21-saved-history.md) | 5 | T11, T20 | done |
| 10 | [T22 Full acceptance check](T22-acceptance.md) | all | T08, T16, T21 | todo |
| 11 | [H01 Check IndexedDB on phones](H01-check-indexeddb-on-phones.md) (person) | 4 | T08 | todo |
| 11 | [H02 Acceptance check on phones](H02-acceptance-on-phones.md) (person) | all | T22 | todo |

The longest chain of agent work is T00 → T01 → T09 → T12 → T15 → T18 → T19 → T20 → T21 → T22. Start with T00 and the other wave 1 tasks, and do not let T09 wait.

**H01 and H02 need a person with an iOS and an Android phone.** Everything else can be done and checked by an agent, except that a maintainer starts the phone builds for T08. Both come last and block no other task. Until H01 is done, we assume that it passes.

## Rules

**`master` deploys the web app on every push.** So each task must leave the app working and safe on its own, with no half-finished behaviour visible to users.

1. **Claim** a task by pushing its branch, named after its file: `offline/T05-horizon-client-core`. Check first that it does not exist: `git ls-remote --heads origin 'offline/*'`. The branch is the claim, so nobody edits a shared list.
2. **Work in your own checkout or worktree,** branched from the latest `master`.
3. **Read** the task, its spec sections and the task files that own the contracts you use. `AGENTS.md` applies.
4. **Stay within the listed files.** Changing others is fine when the compiler requires it, but say so in the PR. If the task turns out to need a different design, stop and say so.
5. **Contracts are fixed.** Others build on them before your code exists. To change one, update its task file in a separate PR first.
6. **Finish** when every "Done when" item is met and `npm run test:unit`, `npm run test:e2e` and `npm run check` pass. List each item in the PR with the name of its test or the output of its command. If an item turns out to be untestable, say so in the PR. Do not mark it as done.
7. **Set `status: done`** in the task file and in the table above, in the same PR. One task per PR, target `master`.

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
| `package.json`, `package-lock.json` | T00, T07 | Both add dev dependencies, T07 also `idb`. The second to merge runs `npm install` again |
| `i18n/locales/en/*.json` | T04, T16, T18, T19 | Add keys, do not reorder |

## Testing

Every "Done when" item has a label that says how it is checked:

| Label | Meaning | Command |
|---|---|---|
| [unit] | Vitest, next to the code. Tests run in Node without a DOM, so put rules in pure functions | `npm run test:unit` |
| [e2e] | Playwright, against the production web build and fake Horizon servers (T00) | `npm run test:e2e` |
| [check] | A command whose output decides | as given |
| [perf] | Median of 5 runs on one machine, compared as described. Not in CI | `npm run test:perf` |
| [live] | Read-only, against the real servers. Not in CI | `npm run test:live` |
| [human] | Only a person can do it. Only in H01 and H02 | - |

- **Do not use `npm test` as a criterion.** It already fails on `master` with 94 type errors, and its lint step checks no files. `npm run check` (T00) fails only on new errors.
- **For a bug fix,** see the new test fail on the old code first.
- **Unit tests** cover rules and long waiting times, with fake timers. The page clock can be moved in e2e tests, the worker's cannot.
- **Tasks from wave 1** that finish before T00 is merged run `npx vitest run --dir src`, and compare the output of `npx tsc --noEmit` with `master`.
- **Nothing may submit a transaction to a real network,** except the testnet steps in H02. Use random keys in tests. Never put secret keys in the repository, a PR or a log.
