# Signing with a fingerprint or Face ID

Status: draft of 2026-12-25, rewritten on 2026-12-30 to make the change smaller. Implemented on 2026-12-30, but the checks on devices in section 6 are still open. For [SunceWallet/sunce#419](https://github.com/SunceWallet/sunce/issues/419).
Written against `d92dd0a1`, so it needs #422 and #423. Nothing in here was tried on a device yet.

## 1. Summary

**Problem.** On a phone, every transaction of a password-protected account needs the password. The app itself can already be unlocked with a fingerprint.

**Proposal.** A switch in the settings of each account, on Android and iOS. Turning it on needs the password once. After that, "Confirm" on the review screen opens the system's fingerprint or Face ID prompt instead of asking for the password. The password always stays as a way in.

**How.** The fingerprint does not just answer "yes". It releases a random key from the phone's secure hardware, and that key decrypts a second copy of the account's secret key. Without the right finger there is nothing to decrypt it with. The plugin we already ship can do this, so there is no new dependency.

**Why not reuse the check of the app lock?** It only returns yes or no (F1). The password or secret key would have to be stored so that the app can read it at any time, which makes the password pointless.

### Terms

- **Biometrics:** fingerprint or face, whatever the phone offers.
- **Sealing key:** a random key, one per device, that the system only hands out after a biometric check.
- **Sealed copy:** the secret key of one account, encrypted with the sealing key.

## 2. Requirements

| # | Given | When | Then |
|---|---|---|---|
| B1 | The phone supports biometrics, and the account has a password | The account settings open | There is a switch for signing with biometrics. It is off by default. If no finger or face is set up on the phone, it is disabled and says so |
| B2 | The switch is off | The user turns it on | The app asks for the password, then for biometrics. Only if both succeed is it on |
| B3 | The switch is on | The user turns it off | It is off at once, and the sealed copy is deleted |
| B4 | It is on | A transaction is reviewed | No password field. "Confirm" has a fingerprint icon, and there is a "Use password" link. The prompt does not open by itself, so that the user reads the transaction first |
| B5 | - | The user presses "Confirm" and passes the check | The transaction is signed and goes on as today. One check gives one signature, and only of the transaction that was on the screen when "Confirm" was pressed |
| B6 | The prompt is open | The user cancels it, or it times out | Nothing is signed or sent, and the review screen stays as it was. A WalletConnect request is not rejected |
| B7 | - | The check fails, or the system blocks it after too many attempts | The password field appears and says so. "Use fingerprint" leads back |
| B8 | It is on | A finger or face is added on the phone, or all are removed. On iOS, removing one is enough | The next attempt of each account says so, turns its switch off and asks for the password. It can be turned on again in the account settings |
| B9 | It is on | The user changes the password | It stays on |
| B10 | It is on | The password is removed, or the account is deleted | The sealed copy is deleted too |
| B11 | It is on | The secret key is exported, or the password is changed or removed | This still needs the password |
| B12 | The phone's PIN is known, but not the password | - | It is not enough to sign. The PIN is not offered as a fallback, and adding a finger leads to B8 |
| B13 | The app lock is on | A transaction is signed with biometrics | The app does not lock itself after a passed check, and unlocking with the PIN still works afterwards. If the user leaves the app while the prompt is open, it locks as usual. On Android, it also locks after a prompt that was canceled or failed, see decision 7. The review screen is still there after unlocking |
| B14 | - | The app lock is turned on or off | Signing with biometrics stays as it is, and the other way round |

B4 to B8 apply wherever the review form is used: own transactions, multi-signature requests, pasted and SEP-7 transactions, WalletConnect, and the login at anchors.

### Non-goals

- Desktop and web. Biometrics are reported as unavailable there, so nothing changes
- Accounts without a password. They sign without any check today
- One check for several signatures
- Biometrics for anything in B11
- Turning it on, also again after B8, from the review screen, see decision 2

## 3. Findings

### The app

| # | Finding | Where |
|---|---|---|
| A1 | All signing with a password goes through one form and one function | `ReviewForm.tsx`, and `signTransaction` in `src/Generic/lib/transaction.ts`. It has three callers: `TransactionSender`, `WalletConnectHandler`, `useTransferState` |
| A2 | On phones, the signing itself runs in the outer page, not in the iframe with the UI | `src/App/cordova/keystore.ts` |
| A3 | A caller that gets an error other than a wrong password gives up. WalletConnect even rejects the request | `submit` in `WalletConnectHandler.tsx` |
| A4 | IDs of deleted accounts are used again | `createNextID` in `accounts.tsx` takes the highest ID plus one |
| A5 | Android's prompt is a screen of its own, so it pauses and resumes the app. That starts the app lock, stops all streams, and holds up new transactions until the accounts are checked again | `onPause` and `onResume` in `app.cordova.ts`, `createTransaction` in `transaction.ts` |
| A6 | A new WalletConnect request replaces the one on the screen at any time, also while a prompt is open. The old review form is then unmounted | `WalletConnectRequestDialog` in `WalletConnectHandler.tsx` |
| A7 | `removeKey` of the `key-store` library throws if there is no such key | `node_modules/key-store/lib/index.js` |
| A8 | Renaming an account and changing its password read its public data and write all of it back | `renameAccount` and `changePassword` in `accounts.tsx` |

### The plugin

`cordova-plugin-fingerprint-aio` 5.0.3, the version in `cordova/package-lock.json`. Read from its source, as the README does not mention most of this.

| # | Finding | Consequence |
|---|---|---|
| F1 | `show`, which the app lock uses, only returns success. `registerBiometricSecret` and `loadBiometricSecret` store and return a text, protected by the Android Keystore or the iOS Keychain | Use the latter two |
| F2 | It holds one secret per app, and has no function to delete it | Store a sealing key instead of secret keys. Left over, it opens nothing |
| F3 | `invalidateOnEnrollment` is off by default. On iOS, the phone's passcode is then enough | Always pass `true` (B8, B12) |
| F4 | Without `disableBackup: true`, Android offers the PIN after "Cancel". The plugin then reports success, with `"biometric_success"` in place of the secret | Always pass `true`. Never use anything as sealing key that does not have its 32 characters |
| F5 | **On Android, options stay set for later calls.** After a prompt with `disableBackup: true`, the app lock would lose its PIN fallback. Someone whose finger is not recognized could not open the app | `bioAuthenticate()` must pass `disableBackup: false` itself (B13). Only on Android, as iOS would then show a fixed "Use Pin" |
| F6 | An empty text does not reset such an option either | Never pass a `description` on Android, as the app lock would show it |
| F7 | iOS stores the secret without a prompt | Load it once right after storing, so that the Face ID permission is asked for in the settings, not at the first payment |
| F8 | On Android, `isAvailable` also accepts weak face recognition, which cannot protect a key | Turning it on fails there. The text suggests a fingerprint, see 4.4 |
| F9 | Only one call at a time gets an answer, and this includes `isAvailable`. On Android, each call replaces the callback of the one before | All calls go through one queue, see "Prompts" in 4.2 |
| F10 | On Android, -113 (no secret) is the answer after a finger was added. The plugin then deletes its key, and silently makes a new one at the next call. So the next account passes the prompt, and only then gets -100. The same happens if the system deleted the key, and after a restored backup | When loading on Android, treat -100 like -113 |
| F11 | On Android, -106 (no finger or face is set up) comes before the key is touched. Android has deleted the key by then | When loading on Android, treat -106 like -113 too |
| F12 | The button to cancel says "Cancel" on Android, whatever the language | Pass a translated `cancelButtonTitle`. It then stays set for the app lock too (F5), which does no harm |
| F13 | On iOS, the secret is loaded on the main thread, which waits until the prompt is answered | The page probably stands still meanwhile. To be tried, see section 6 |

## 4. Design

### 4.1 Storage

- **Sealing key:** `nanoid(32)`, 192 random bits, stored with `registerBiometricSecret`.
- **Sealed copies:** a second store of the `key-store` library, the one that already encrypts the accounts. It is saved in the secure storage under the new key `biometric-keys`, with the account's `id` as key ID and the sealing key as password. One iteration is enough, as there is no weak password to stretch.

"Account ID" means `id` in all of this section, not `accountID`, which is a public key.

`initKeyStore` gets the storage key and the iterations as parameters, so both stores share its queue and its handling of failed writes. Registering the handlers moves out of it, as they now need both stores.

If `biometric-keys` is missing or cannot be read, the app starts with an empty store. It must not end in the "Could not initialize keystore" message, which closes the app and suggests to wipe its data.

The existing store keeps its format, so there is no migration, and an older version of the app keeps working.

### 4.2 Outer page

A new file `src/App/cordova/bio-signing.ts` with three handlers:

**Turn on** (`EnableBiometricSigning`: account ID, password, prompt texts)

1. Decrypt the secret key with the password. If that fails, it is the wrong password.
2. If there are sealed copies, of any account, load the sealing key. If that is canceled or fails, stop and change nothing. Only a `BiometricResetError` goes on with step 3.
3. If there are none, or the sealing key is gone, register a new one. On iOS, load it once (F7).
4. Save the sealed copy.

Step 2 must not register a new key after just any failure. iOS does so without a prompt, so a short lockout would make the copies of all other accounts useless.

Copies that belong to a lost sealing key stay until their account is used. They open nothing, and each account then gets its own notice (B8).

**Turn off** (`DisableBiometricSigning`: account ID): delete the sealed copy, if there is one. No prompt.

**Sign** (`SignWithBiometrics`: account ID, transaction, prompt texts)

1. Read the transaction. If there is no sealed copy, stop with a `BiometricResetError`, without a prompt.
2. Load the sealing key, which opens the prompt.
3. Decrypt the copy, and check that it belongs to the public key of the account.
4. Sign the transaction of step 1, and return it.

One call is one prompt and one signature of one transaction, so B5 needs no further rules. Neither the secret key nor the sealing key leaves the handler or outlives it.

Loading the sealing key fails in one of three ways, for "Turn on" and "Sign" alike:

| Answer of the plugin | Error | Effect when signing |
|---|---|---|
| Canceled: -108 and -109, on Android also 3, which means that the prompt timed out | `BiometricCanceledError` | None |
| Sealing key gone: -113, on Android also -100 and -106 (F10, F11). When signing, also no copy, or one that cannot be decrypted or does not match | `BiometricResetError` | The sealed copy of this account is deleted |
| Anything else, such as too many attempts, or a text that is no sealing key (F4) | `BiometricFailedError` | None. The copy stays |

Storing a new sealing key (step 3 of "Turn on") is either canceled or a `BiometricFailedError`. There, -100 means for example weak face recognition (F8), not a reset.

**Changes to existing handlers:**

- `RemoveKey` deletes the sealed copy first, if there is one. Most accounts have none, and deleting them must not fail (A7). Because of A4, a new account could otherwise sign with the key of a deleted one. Step 3 of "Sign" is a second safeguard.
- `SaveKey` does the same if the account has no password afterwards (B10). Otherwise the copy stays, as the secret key is the same (B9).
- If the sealed copy cannot be deleted, both stop with that error and change nothing else. The user can try again.
- `GetPublicKeyData` always sets `biometricSigning` to `true` or `false`, depending on whether there is a sealed copy. A value in the saved data, which can get there because of A8, is overwritten and never used. Desktop and web leave it out, which means off.
- `bioAuthenticate()` passes `disableBackup: false` on Android (F5).

**Prompts.** Two rules, both in the outer page:

1. **One queue for all calls to the plugin,** in `bio-auth.ts`: the app lock, its test, `isBiometricAuthAvailable` as a whole, storing and loading. A call starts when the one before has its answer. This replaces the wait for `bioAuthInProgress` in `setupBioAuthAvailableHandler`.
2. **Only a passed check keeps the app from locking** (A5, B13). The handlers use the 750 ms rule that the test of the app lock already has: `refreshLastNativeInteractionTime()` right before each call to the plugin that opens a prompt, when its turn in the queue has come, and again only when that call succeeds. After a prompt that was canceled or failed, the `resume` locks the app as usual.

Canceling must not count as passed. When the user leaves the app, Android cancels the prompt with the same code as the cancel button (-108), and delivers it right before the `resume`. The app would then stay open for whoever comes back.

`pause` and `resume` still reach the UI, as they do with the app lock today. So on Android, streams restart after each prompt, and the next new transaction may have to wait until the account is checked again. The one that was just signed is not affected. iOS sends neither for a prompt, as Cordova only sends `pause` there when the app goes to the background.

There are no timers for a lost answer. By its source, Cordova on Android delivers the answer before the `resume`, so none should get lost once calls do not overlap. If it happens anyway, the queue stands still until the app is restarted. That is the safe side: nothing is signed, and the app lock does not open.

### 4.3 App

When "Confirm" is pressed with biometrics on:

1. The form calls "Sign" with its account and transaction.
2. If the form is still there and still shows the same account and transaction, it calls `onConfirm` with the signed transaction in the form values: `{ password: null, signedTransaction }`. Otherwise it drops it, so nothing is sent for a review screen that is gone (A6).
3. The callers of A1 use `signedTransaction` if there is one, instead of calling `signTransaction`. Everything after that is as today. For the login at anchors, `performWebAuth` passes it on, through `useDepositState` and `useWithdrawalState`.

So all errors of biometrics stay in the form. A canceled prompt cannot reject a WalletConnect request (A3).

- `Account` gets an optional `biometricSigning`.
- `AccountsContext` gets functions to turn it on, to turn it off, and to sign. Each reads the account again if its switch has changed, also after a `BiometricResetError`.
- The form keeps in its own state whether it shows the button or the password field, as some callers hold on to an old `Account` object.
- "Confirm" shows that it is loading while the prompt is open, as it does today while signing, so it cannot be pressed twice.

### 4.4 Screen

**Review form,** if it is on for the account:

```
        … transaction details …

             Use password

        [ (fingerprint)  Confirm ]
```

"Use password" shows the field of today, with a "Use fingerprint" link. After "canceled", nothing changes. After a failure, the field appears by itself, with the reason as its label:

| Failure | Label |
|---|---|
| `BiometricFailedError` | That didn't work. Enter your password |
| `BiometricResetError` | The fingerprints on this phone have changed. Enter your password |

After a `BiometricResetError`, a line below the field replaces the "Use fingerprint" link: "You can turn signing with a fingerprint on again in the account settings".

**Account settings,** below "Change Password". Shown if the account has a password and the phone supports biometrics, which is read each time the settings open. If no finger or face is set up, the switch is disabled and points to the system settings, like the one of the app lock. If it is on, it can always be turned off:

```
(fingerprint)  Sign with fingerprint                 [ on ]
               Confirm transactions without the password
```

Turning it on opens a small dialog with the password field and this text:

> Everyone whose fingerprint is set up on this phone will be able to sign transactions of this account. Keep your password: you still need it to export the secret key, and whenever the fingerprints on this phone change.

The first sentence matters because phones are shared with partners and children. The second one because a password that is rarely typed is easily forgotten.

If turning it on fails, the dialog stays open and the switch stays off. A wrong password shows as today, and "canceled" shows nothing. Anything else shows one text:

- **Android:** That didn't work. Check in the system settings that a fingerprint is set up, or try again later. Some phones do not support signing with a fingerprint
- **iOS:** That didn't work. Check in the system settings that Face ID or Touch ID is set up and allowed for Sunce, or try again later

**Texts:** in all 7 languages. iOS says "Face ID / Touch ID" instead of "fingerprint", like the app lock does today. The prompt names the account: "Sign as {{accountName}}". It goes into `title` on Android and `description` on iOS (F6). Android also gets the text of its cancel button (F12).

The iOS permission text `FACEID_USAGE_DESCRIPTION` in `cordova/package.json` is a blank today. It should say what Face ID is used for.

## 5. Security

| Situation | Password only | With biometrics |
|---|---|---|
| Phone lost, locked | Safe unless the password is guessed | Same. The sealing key does not leave the phone's secure storage |
| Someone knows the phone's PIN | Cannot sign | Same (B12) |
| Another person's finger is set up on the phone | Cannot sign | **Can sign.** The dialog says so |
| The owner is asleep or forced | Must reveal the password | **Weaker.** A finger or a look is enough |
| Someone watches the user sign | Sees the password | Sees nothing |
| Backup restored on another phone | Password needed | Same. The sealing key is not part of backups, so B8 applies |
| Malicious code inside the app | Can read a password as it is typed, and then has the secret key of that account | **Weaker.** One passed check is enough to get the secret keys of **all** accounts that have the switch on |

About the last row: the iframe has the same origin as the outer page and is not sandboxed. Code in it can call the plugin and read `biometric-keys` directly, without our handlers. So "one check gives one signature" (B5) guards against mistakes in our own code, not against malicious code. Separating the two pages would help the password as well, but is a task of its own.

So it is a trade of some protection for convenience. That is why it is off by default, and set per account: a savings account can keep asking for the password.

## 6. Tasks

**First, before building anything,** try these on one phone of each kind. The design depends on them:

| Expected | Otherwise |
|---|---|
| iOS answers -113 after a face or finger was added | If it is -102, B8 would never happen, and turning the switch on again would fail as long as any sealed copy is left. Then, after a -102 on iOS, ask the plugin's `isAvailable`, without `allowBackup`. If it says "available" or -106, treat the -102 as a `BiometricResetError`. Otherwise it is a lockout or a denied permission, and the copy stays. At worst, some failed attempts turn the switch off without need |
| On iOS, the app survives being left with the prompt open, and locks when the user comes back (F13) | Our own version of the plugin, which loads the secret in the background |
| On Android, the answer always arrives before the `resume` of its prompt | The app also locks after a passed check. That is a nuisance, but safe. The 750 ms rule in 4.2 then needs another look |

**Then** one PR, as the parts are not useful alone:

| Part | Files |
|---|---|
| Sealed copies, handlers, prompts, and their unit tests | new `src/App/cordova/bio-signing.ts`, `keystore.ts`, `storage.ts`, `bio-auth.ts`, `app.cordova.ts` there |
| Messages and types | `shared/ipc.ts`, `shared/types/{ipc,keystore,cordova}.d.ts`, `src/Platform/key-store.ts` |
| Account and errors | `src/App/contexts/accounts.tsx`, `src/Generic/lib/errors.ts` |
| Review form | `ReviewForm.tsx`, `TransactionReviewDialog.tsx` (type only) |
| Passing on the signed transaction | `TransactionSender.tsx`, `WalletConnectHandler.tsx`, `TransferAuthentication.tsx`, `useTransferState.ts`, `useDepositState.ts`, `useWithdrawalState.ts` |
| Switch and dialog | `src/AccountSettings/components/` |
| Texts | `i18n/locales/*/{account,account-settings,generic}.json`, `cordova/package.json` |

**Unit tests,** with a fake plugin, which shares one callback between all calls like the one on Android (F9), and the fake storage of `keystore.test.ts`. That one knows only the key `keys` today, and has to keep the data of each key apart:

- Turn on, then sign: the signature is valid for the account, and of the given transaction
- Wrong password: no prompt, and nothing is saved
- A second account uses the same sealing key, and both can sign
- Each row of the failure table in 4.2, with -100, -106 and 3 on both systems, and that turning it on repairs a reset
- `"biometric_success"` in place of the sealing key is never used as one, neither to sign nor to turn it on
- Turning on a second account during a lockout fails, and the first one can still sign afterwards
- After a reset, the other accounts get a `BiometricResetError` too, also if the first one was turned on again
- `biometric-keys` missing or broken: the app starts, and the accounts are there
- Delete an account, create one with the same ID: it cannot sign with the old key (A4)
- Password changed: still works. Password removed: the copy is gone. Turned off, then renamed: it stays off (A8)
- **An account that never had the switch on:** deleting it, removing its password and turning the switch off all work (A7)
- The sealed copy cannot be deleted: the account and its password stay
- Two calls to the plugin at once: the second starts after the answer of the first, and both get their own
- With the app lock on, a `resume` right after a passed check does not lock the app. After a canceled or failed one, it does
- **All calls to the plugin pass the options of F3, F4 and F5.** A missing one goes unnoticed in normal use

Stories for the review form with biometrics on and after a reset. There is no DOM in the unit tests, so whether the form drops a signed transaction (A6) is checked by hand. The end-to-end tests run the web build, which has no biometrics, so they only check that nothing changed there.

**By hand, before release.** The unit tests cannot cover this, and the plugin's behavior is only known from its source:

| Check | Android | iOS |
|---|---|---|
| Turn on, sign, cancel, turn off | ✓ | Face ID and Touch ID |
| Log in at an anchor, and answer a WalletConnect request | ✓ | ✓ |
| Add a finger or face, then sign with two accounts, and turn both on again (B8) | ✓ | ✓ |
| Fail until the system blocks it (B7) | ✓ | ✓ |
| Leave the prompt alone until it goes away. Nothing is signed (B6) | ✓ | ✓ |
| Let a dApp send a second WalletConnect request while the prompt for the first one is open, then pass the check. Nothing is sent (A6) | ✓ | ✓ |
| App lock on: sign, then lock and open the app with the PIN (B13, F5) | ✓ | ✓ |
| App lock on: sign. The app does not lock. Then cancel a prompt. Android locks, and the review screen is still there after unlocking. iOS does not lock (B13) | ✓ | ✓ |
| App lock on: leave the app while the prompt is open, and come back after a minute. The app locks (B13) | ✓ | ✓ |
| Rotate the phone while the prompt is open. Signing works after that | ✓ | ✓ |
| Remove all fingers or faces, or the screen lock, set them up again, then sign (F10, F11) | ✓ | ✓ |
| Deny the Face ID permission. The dialog says where to allow it | - | ✓ |
| A phone with weak face recognition only (F8) | ✓ | - |

Rotation is a risk on Android: from its source, the plugin does not open its prompt again if its screen is created again. Its empty screen then probably covers the app until the user presses "Back", which counts as canceled.

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **One handler that opens the prompt and signs, with a sealed copy of the secret key** | **Chosen.** The password is stored nowhere, one check gives one signature, and changing the password breaks nothing |
| Unlock first, and sign with a one-time token in place of the password | The callers of A1 would not change. But the secret key would wait in memory between two messages, and the token needs rules for its transaction, its expiry and its own failures |
| Store the password behind biometrics, and fill it in | Less code, as only the review form changes. But people use passwords elsewhere too, it is outdated after each change, and code in the UI could keep it |
| Yes-or-no check like the app lock | No real protection, see section 1 |
| Turn it on for everyone who uses the app lock | The app lock accepts the PIN and guards viewing, not spending. It would lower the protection of all accounts without asking, and needs each password once anyway |
| One switch for all accounts | Needs the password of each account at once, and savings could not be kept apart |
| Remember the password for some minutes | Works on desktop too, but whoever holds the unlocked phone can sign |
| Keep the sealed copy in the account's public data | Less code, and it is deleted with the account. But each switch and each reset would rewrite the store that holds the wallet's keys, and the UI would see the sealed copies |
| Another plugin, or our own | Only if the checks in section 6 fail |

## 8. Decisions

1. **Independent of the app lock** (2026-12-25). The switch is offered whether or not the app lock is on, and neither changes the other.
2. **Only turned on in the account settings** (2026-12-25, extended on 2026-12-30). The review screen does not offer it, also not after a reset, as an earlier draft did. A security setting does not belong in the middle of a payment, where it adds a second prompt and failures of its own.
3. **A changed finger or face turns it off account by account** (2026-12-26), at the next attempt of each. Until then, the switch of the others still says "on".
4. **The sealed copies have their own store** (2026-12-26). Turning the switch on or off, signing and resets never write to the wallet's main store.
5. **Opening the prompt and signing are one step** (2026-12-30). This replaces the token of earlier drafts, see section 7.
6. **Few texts for failures** (2026-12-30). The user can only enter the password or check the system settings, whatever the exact reason.
7. **On Android, a canceled prompt locks the app, if the app lock is on** (2026-12-30). An earlier draft ignored `pause` and `resume` during a prompt, and relied on `visibilitychange` to notice that the user had left. If that event had been late or missing, the app would have stayed open. Now a mistake in the order of events locks the app once too often instead.
