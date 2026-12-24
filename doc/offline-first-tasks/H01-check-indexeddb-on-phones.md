---
id: H01
title: Check IndexedDB on phones
status: todo
needs: [T08]
spec: ["8 (check before step 4)", "9"]
meets: []
human: true
---

## Goal

Know whether saved data survives on real phones. Storage behaviour in app web views, and what an app update does to it, cannot be trusted from a simulator.

**T17 waits for this.** It takes about 15 minutes per phone, plus one look a week later.

## Do

Use the storage check build from T08. It shows PASS or FAIL for each line, so nothing has to be interpreted.

The builds come from the branch `offline/T08-phone-storage-check`, which is never merged. A maintainer starts "Build Android artifacts" and "Build iPhone artifact" on it, each twice. The second build automatically has a higher version.

**On an iPhone, use one without Sunce Wallet, or back up all secret keys first:** the check build replaces the app there. On Android it is a separate app.

1. Install it, open it, wait for "Written".
2. Force-quit the app, open it again, and copy the result.
3. Restart the phone and repeat.
4. Install the second build (higher version) over it, and repeat.
5. Leave it unused for 7 days, then open it once more. T17 does not wait for this step.

| Platform | First start | After force-quit | After phone restart | After app update | After 7 days | `persist()` |
|---|---|---|---|---|---|---|
| iOS (version: ) | | | | | | |
| Android (version: ) | | | | | | |

## Done when

- [human] Every cell except "After 7 days" says PASS or FAIL.
- If one of them says FAIL, spec section 5 is revisited before T17 starts.
