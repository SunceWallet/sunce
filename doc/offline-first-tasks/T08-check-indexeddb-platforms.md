---
id: T08
title: Check IndexedDB in browsers and Electron
status: todo
needs: [T00]
spec: ["8 (check before step 4)", "9"]
meets: []
---

## Goal

Know whether IndexedDB works and survives a restart in browsers and Electron, and prepare the same check for phones (H01). **Steps 4 and 5 depend on the answer.**

## Files

- new: `e2e/storage-platforms.spec.ts`, `e2e/fixtures/storage-check/`
- On a separate branch that is never merged: the storage check build for phones

## Do

1. The check: write a record from the page and one from a worker, and read each from the other side. After a restart with the same profile, read both again. Also report whether `navigator.storage.persist` exists and what it returns.
2. Run it in Chromium and WebKit over `http://localhost`, and in Electron from `file://` with the same `webPreferences` as `electron/src/window.ts`. Playwright can start all three.
3. For H01, put the check on the start screen of an iOS and an Android build, showing PASS or FAIL per line. Make two builds, the second with a higher version. The existing manual GitHub workflows can build them. Starting those is up to a maintainer, so ask.

| Platform | Page | Worker | After restart | `persist()` |
|---|---|---|---|---|
| Chromium | PASS | PASS | PASS | `false` |
| WebKit | PASS | PASS | PASS | `false` |
| Electron, `file://` | PASS | PASS | PASS | `true` |

Chrome and Electron on macOS, WebKit as built by Playwright for Linux, in CI. `false` means that the browser did not promise to keep the data, which it usually does only for sites that are used often or installed.

## Done when

- [e2e] `storage-platforms.spec.ts` covers the three platforms, and fails if a record is missing after the restart.
- [check] The table is filled in from its output and committed. If any platform fails, stop and raise it: spec section 5 has to be revisited before T17.
- [check] The branch for the phone builds exists, and the check passes there in the browser. H01 links to the builds.
