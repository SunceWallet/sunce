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

**Nothing waits for this.** It is done last, together with H02, and until then we assume that it passes (decided on 2026-12-24). It takes about 15 minutes per phone, plus one look a week later.

## Expected

From public documentation and the current WebKit source, not from a phone:

- **Restarts and app updates:** PASS. The app's address is fixed (`app://localhost` on iOS, `https://localhost` on Android). iOS [keeps `Library` across updates](https://developer.apple.com/library/archive/technotes/tn2285/_index.html), and WebKit [stores website data there](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/WebsiteData/Cocoa/WebsiteDataStoreCocoa.mm). Changing the scheme, hostname, app ID or signing key can lose the data.
- **After 7 days:** PASS. WebKit's 7-day deletion [skips `localhost`](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/NetworkProcess/Classifier/ResourceLoadStatisticsStore.cpp) outside Safari.
- **`persist()`:** `false` on both, which is not a FAIL. [Android web views do not support it](https://groups.google.com/a/chromium.org/g/chromium-discuss/c/AWMgYFD_gJs), and WebKit grants it only to exempt domains. So the system [may delete the data](https://webkit.org/blog/14403/updates-to-storage-policy/) when storage runs low.

## Do

Use the storage check build from T08. It shows PASS or FAIL for each line, so nothing has to be interpreted.

The builds come from the branch `offline/T08-phone-storage-check`, which is never merged. A maintainer starts "Build Android artifacts" and "Build iPhone artifact" on it, each twice. The second build automatically has a higher version.

**On an iPhone, use one without Sunce Wallet, or back up all secret keys first:** the check build replaces the app there. On Android it is a separate app.

1. Install it, open it, wait for "Written".
2. Force-quit the app, open it again, and copy the result.
3. Restart the phone and repeat.
4. Install the second build (higher version) over it, and repeat.
5. Leave it unused for 7 days, then open it once more.

| Platform | First start | After force-quit | After phone restart | After app update | After 7 days | `persist()` |
|---|---|---|---|---|---|---|
| iOS (version: 15.8.2, iPhone 6s) | PASS | PASS | PASS | | | `true` |
| Android (version: 13) | PASS | PASS | PASS | PASS | | `false` |

## Done when

- [human] Every cell except "After 7 days" says PASS or FAIL.
- If one of them says FAIL, spec section 5 is revisited before the next phone release.
