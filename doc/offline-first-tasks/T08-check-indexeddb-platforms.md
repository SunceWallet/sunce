---
id: T08
title: Check IndexedDB on every platform
status: todo
needs: []
spec: ["8 (check before step 4)", "9"]
meets: []
---

## Goal

Know whether IndexedDB works, and survives a restart, everywhere the app runs. **Steps 4 and 5 depend on the answer.** Needs a person with devices for iOS and Android.

## Do

With a throwaway build, not to be merged: write a record from the UI and one from the net worker, read each from the other side, quit the app, start it again and read both.

| Platform | Origin | UI | Worker | After restart | After app update |
|---|---|---|---|---|---|
| Web (Chrome, Safari) | `https://` | | | | |
| Electron, packaged build | `file://` | | | | |
| iOS device | `app://localhost` | | | | |
| Android device | `https://localhost` or `app://` | | | | |

Also note whether `navigator.storage.persist` exists and what it returns.

## Done when

The table above is filled in and committed. If any platform fails, stop and raise it: spec section 5 has to be revisited before T17.
