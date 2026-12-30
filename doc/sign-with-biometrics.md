# Signing with a fingerprint or Face ID

Status: draft of 2026-12-25, revised on 2026-12-26 after two reviews, on 2026-12-29 after a third, and on 2026-12-30 after a fourth. Not started. For [SunceWallet/sunce#419](https://github.com/SunceWallet/sunce/issues/419).
Written against `d92dd0a1`. Nothing in here was tried on a device yet, see section 6.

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
| B6 | The prompt is open | The user cancels it | Nothing is signed or sent, and the review screen stays as it was. A WalletConnect request is not rejected. A prompt that goes away without an answer counts as canceled. So does one whose review screen is gone, or shows another transaction, when the answer arrives |
| B7 | - | The check fails, or the system blocks it after too many attempts | The password field appears with the reason. "Use fingerprint" leads back |
| B8 | It is on | A finger or face is added on the phone, or all are removed | The next attempt of each account says so, turns its switch off and asks for the password. Below the password field, the user can choose to turn it on again |
| B9 | It is on | The user changes the password | It stays on |
| B10 | It is on | The password is removed, or the account is deleted | The sealed copy is deleted too |
| B11 | It is on | The secret key is exported, or the password is changed or removed | This still needs the password |
| B12 | The phone's PIN is known, but not the password | - | It is not enough to sign. The PIN is not offered as a fallback, and adding a finger leads to B8 |
| B13 | The app lock is on | A transaction is signed with biometrics | The app does not lock itself because of the prompt, whether it is passed or canceled, and unlocking with the PIN still works afterwards. If the user leaves the app while the prompt is open, it locks as usual |
| B14 | - | The app lock is turned on or off | Signing with biometrics stays as it is, and the other way round |

B4 to B8 apply wherever the review form is used: own transactions, multi-signature requests, pasted and SEP-7 transactions, WalletConnect, and the login at anchors.

### Non-goals

- Desktop and web. Biometrics are reported as unavailable there, so nothing changes. They would need another technique (Touch ID in Electron, passkeys in browsers)
- Accounts without a password. They sign without any check today
- One check for several signatures
- Biometrics for anything in B11
- Turning it on for the first time from the review screen, see decision 2

## 3. Findings

### The app

| # | Finding | Where |
|---|---|---|
| A1 | All signing with a password goes through one form and one function | `ReviewForm.tsx`, and `signTransaction` in `src/Generic/lib/transaction.ts`. It has three callers: `TransactionSender`, `WalletConnectHandler`, `useTransferState` |
| A2 | On phones, the signing itself runs in the outer page, not in the iframe with the UI | `src/App/cordova/keystore.ts` |
| A3 | A caller that gets an error other than a wrong password gives up. WalletConnect even rejects the request | `WalletConnectHandler.tsx`, `submit` |
| A4 | IDs of deleted accounts are used again | `createNextID` in `accounts.tsx` takes the highest ID plus one |
| A5 | The system prompt pauses and resumes the Android app, which would trigger the app lock. The test prompt avoids it with `refreshLastNativeInteractionTime()`, but only if it succeeds | `onResume` and `setupBioAuthTestHandler` in `app.cordova.ts` |
| A6 | `TransactionSender` keeps the last password error when the dialog closes, so the form of the next transaction gets it too | `submitTransaction` in `TransactionSender.tsx` |
| A7 | While WalletConnect signs, its review form is disabled. That hides "Confirm" and shows the links of a finished transaction | `disabled={pending}` in `WalletConnectHandler.tsx` |
| A8 | Whether biometrics are available is read once, when the app starts. On iOS, a lockout counts as available since #422: after a -100, `isBiometricAuthAvailable` asks the plugin a second time, with `allowBackup` | `SettingsProvider` in `settings.tsx`, `isBiometricAuthAvailable` in `bio-auth.ts` |
| A9 | On phones, every error while signing is reported as a wrong password | `respondWithSignedTransaction` in `keystore.ts` |
| A10 | `removeKey` of the `key-store` library throws if there is no such key | `node_modules/key-store/lib/index.js` |
| A11 | `pause` shows the splash screen and `resume` starts the app lock, which hides it again. Each looks by itself whether the last native interaction was more than 750 ms ago. If only `pause` finds so, the splash screen stays until the app is left and opened again | `onPause` and `onResume` in `app.cordova.ts` |
| A12 | A new WalletConnect request replaces the one on the screen at any time, also while a prompt is open. If it was one to sign and submit, `TransactionSender` is unmounted. It would still send the payment, but the dApp would get no answer | `session_request` in `walletConnect.tsx`, `submitSignedTransaction` in `TransactionSender.tsx` |
| A13 | `TransferAuthentication` never clears its password error. After a wrong password, any later failure looks like another one | `submit` in `TransferAuthentication.tsx` |
| A14 | `pause` and `resume` are passed on to the UI as `app:pause` and `app:resume`. The first stops all streams. The second also marks all accounts as unconfirmed, and no new transaction can be created until they are checked again | `onPause` and `onResume` in `app.cordova.ts`, `clearConfirmations` in `stellar.tsx`, `createTransaction` in `transaction.ts` |

### The plugin

`cordova-plugin-fingerprint-aio` 5.0.3, the version in `cordova/package-lock.json`. Read from its source, as the README does not mention most of this.

| # | Finding | Consequence |
|---|---|---|
| F1 | `show`, which the app lock uses, only returns success. `registerBiometricSecret` and `loadBiometricSecret` store and return a text, protected by the Android Keystore or the iOS Keychain | Use the latter two |
| F2 | It holds one secret per app, and has no function to delete it | Store a sealing key instead of passwords. Left over, it opens nothing |
| F3 | `invalidateOnEnrollment` is off by default. On iOS, the phone's passcode is then enough | Always pass `true` (B8, B12) |
| F4 | Without `disableBackup: true`, Android offers the PIN after "Cancel". The plugin then reports success, with `"biometric_success"` in place of the secret | Always pass `true` |
| F5 | **On Android, options stay set for later calls.** After a prompt with `disableBackup: true`, the app lock would lose its PIN fallback, and it repeats until it succeeds, or until no biometrics are set up anymore (#423). Someone whose finger is not recognized could not open the app | `bioAuthenticate()` must pass `disableBackup: false` itself, on Android only (B13, F10) |
| F6 | An empty text does not reset such an option either | Never pass a `description` on Android, as the app lock would show it |
| F7 | iOS stores the secret without a prompt | Load it once right after storing, so that the Face ID permission is asked for in the settings, not at the first payment |
| F8 | On Android, `isAvailable` also accepts weak face recognition, which cannot protect a key | Turning it on fails there, also if the phone has a fingerprint reader that is not set up. Say so (F12), suggest a fingerprint, and leave the switch off |
| F9 | Only one call at a time gets an answer. This includes `isAvailable`. On Android, each call replaces the callback of the one before, so a late answer goes to the newest call. If a prompt is opened while Cordova still waits for the result of another, the new call gets -108 at once, although its prompt opens. The app lock would then try again, get the next -108, and so on without end | One function runs all calls, and never opens a prompt on top of another, see "Prompts" in 4.2 |
| F10 | On iOS, options do not stay set, but `disableBackup: false` replaces the system's text for the passcode button with a fixed "Use Pin" | Do not pass it there |
| F11 | **On Android, a missing key is replaced by a new one without notice.** The user passes the prompt, and only then decryption fails, with -100. Happens if the system deleted the key, and after a restored backup | When loading on Android, treat -100 like -113. Otherwise every later attempt fails the same way |
| F12 | Many error messages are technical, such as `BIOMETRIC_UNKNOWN_ERROR` | Show our own texts |
| F13 | The button to cancel says "Cancel" on Android, whatever the language | Pass a translated `cancelButtonTitle`. It then stays set for the app lock too (F5), which does no harm |
| F14 | On iOS, `isAvailable` tells Face ID and Touch ID apart. Android only says "biometric", or "finger" before Android 9 | Use the right name on iOS |
| F15 | On iOS, the secret is loaded on the main thread, which waits until the prompt is answered | The page probably stands still meanwhile, and gets `pause` and `visibilitychange` only afterwards. To be tried, see section 6 |
| F16 | On iOS, loading the secret only ever fails with -100, -102, -108 or -113 | Too many attempts cannot be told apart there. They get the general text |
| F17 | On Android, -106 (no finger or face is set up) comes before the key is touched. Android has deleted the key by then | When loading on Android, treat -106 like -113 too |
| F18 | Android passes some error codes of the system on as they are, as positive numbers. 3 means that the prompt timed out | Treat 3 as canceled (B6) |
| F19 | On iOS, `isAvailable` answers -101 both if Face ID is not allowed for the app and if the phone has no biometrics | The switch is hidden in both cases, unless it is on. So the dialog has to mention the permission when turning it on fails, see 4.4 |

Error codes: -108, -109 and 3 (F18) are "canceled", -111 and -112 are "too many attempts", -113 is "no secret", -102 is "failed", -106 is "none set up", and -100 is "unknown". On Android, -113 is also the answer after a finger was added. What iOS answers then has to be tried, see section 6.

## 4. Design

### 4.1 Storage

- **Sealing key:** `nanoid(32)`, 192 random bits, stored with `registerBiometricSecret`.
- **Sealed copies:** a second store of the `key-store` library, the one that already encrypts the accounts. It is saved in the secure storage under the new key `biometric-keys`, with the account's `id` as key ID and the sealing key as password. That is the ID in the wallet's main store, not `accountID`, which is a public key. "Account ID" means `id` in all of this section. One iteration is enough, as there is no weak password to stretch. So signing is also faster than with the password.

`initKeyStore` gets the storage key and the iterations as parameters, so both stores share its queue and its handling of failed writes. Registering the handlers moves out of it.

If `biometric-keys` is missing or cannot be read, the app starts with an empty store. It must not end in the "Could not initialize keystore" message, which closes the app and suggests to wipe its data.

The existing store does not change, so there is no migration, and an older version of the app keeps working.

### 4.2 Outer page

A new file `src/App/cordova/bio-signing.ts` with these handlers:

**Turn on** (`EnableBiometricSigning`: account ID, password, prompt texts)

1. Decrypt the secret key with the password. If that fails, it is the wrong password.
2. If there are sealed copies, of any account, load the sealing key. If that is canceled or fails, stop and change nothing. Only a `BiometricResetError` goes on with step 3.
3. If there are none, or the sealing key is gone, register a new one. On iOS, load it once (F7).
4. Save the sealed copy.

Step 2 must not register a new key after just any failure. iOS does so without a prompt, so a short lockout would make the copies of all other accounts useless.

It fails with a wrong password, a `BiometricCanceledError` or a `BiometricFailedError`. The dialog has a text for each, see 4.4.

Copies that belong to a lost sealing key stay until their account is used. They open nothing, and each account then gets its own notice and offer (B8).

**Turn off** (`DisableBiometricSigning`: account ID): delete the sealed copy, if there is one. No prompt.

**Unlock** (`UnlockWithBiometrics`: account ID, transaction hash, prompt texts)

1. Load the sealing key, which opens the prompt.
2. Decrypt the copy, and check that it belongs to the public key of the account.
3. Keep the secret key in memory, and return a random token (`nanoid(32)`) for it.

`SignTransaction` accepts this token in place of the password, once, and only for this account and the transaction with this hash. It computes the hash itself, from the transaction it is about to sign. The secret key is forgotten when it is used, when another unlock starts, and after 10 seconds. No other handler accepts the token, so B11 holds.

| Failure of "Unlock" | Error | Effect |
|---|---|---|
| Canceled (-108, -109, on Android also 3, see F18) | `BiometricCanceledError` | None |
| Sealing key gone (-113, on Android also -100 and -106, see F11 and F17), no copy, or it cannot be decrypted or does not match | `BiometricResetError` | The sealed copy of this account is deleted |
| Anything else, such as too many attempts | `BiometricFailedError`, with the code | None. The copy stays |

**Changes to existing handlers:**

- `RemoveKey` deletes the sealed copy first, if there is one. Most accounts have none, and deleting them must not fail (A10). Because of A4, a new account could otherwise sign with the key of a deleted one. Step 2 of "Unlock" is a second safeguard.
- `SaveKey` does the same if the account has no password afterwards (B10). Otherwise it stays, as the secret key is the same (B9).
- If the sealed copy cannot be deleted, both stop with that error and change nothing else. The user can try again.
- `GetPublicKeyData` adds `biometricSigning`, which says whether there is a sealed copy. It is always derived, never read from the saved data, so the two cannot disagree. Desktop and web leave it out, which means off.
- `bioAuthenticate()` passes `disableBackup: false` on Android (F5, F10).

**Prompts.** One function in `src/App/cordova/bio-auth.ts` runs all calls to the plugin, as only one at a time gets an answer (F9):

- While a prompt is open, another one from the app is not opened and counts as canceled. `isAvailable` waits. The two calls of `isBiometricAuthAvailable` (A8) run as one step, as the second would otherwise wait for the first forever.
- The app lock goes first. If it has to open its prompt while another one has no answer yet, the other one counts as canceled. On Android, the app lock still waits until that answer is there, or is given up as described next. It must not open its prompt on top of the other one (F9).
- On Android, a prompt that has no answer one second after its `resume` counts as canceled too, as the prompt is gone by then. Its `resume` is one whose `pause` came while this same prompt was open, and another `pause` stops the clock. "Turn on" can open two prompts in a row, and the `resume` of the first may only arrive when the second is already open. It must not cancel the second one.
- So a lost answer blocks nothing. An answer that comes even later is ignored if no other call was made. Otherwise it reaches that call (F9), and cannot be told apart. That is unlikely, as Android delivers the answer before `resume`. At worst, the newer prompt counts as canceled, or a check that was passed for the older one counts for it.
- On Android, a -108 that arrives before the `pause` of its prompt does not come from that prompt, but from an older one whose answer was lost (F9). It is ignored, and the real answer still follows through the same callback.
- If `"biometric_success"` arrives in place of the sealing key, it counts as canceled. It must not be tried as a key, as that would delete the sealed copy.

It also decides whether the app locks because of a prompt (B13). This replaces `refreshLastNativeInteractionTime()` for the test prompt, and signing uses it from the start. The 750 ms (A5, A11) stay for links and for the app lock's own prompt.

- A `pause` while such a prompt is open shows no splash screen, and the `resume` that belongs to it does not lock the app. Neither is passed on to the UI, so that signing does not restart the streams or hold up the next payment (A14). It does not matter how long the prompt was open, or whether it was passed.
- If the page is hidden while the prompt is open (`visibilitychange`), the user has left the app. The splash screen is then shown, the UI gets `app:pause`, and the `resume` locks and is passed on as usual. Android probably delivers the answer only when the user comes back, right before `resume`, so the answer must not change this.
- A `pause` that comes after the answer is an ordinary one: the app locks. That is the safe side if iOS delivers it late (F15).

The function does not import `app.cordova.ts`, so it can be tested without starting the outer page. How `pause` and `resume` use it is tested in `app.cordova.test.ts`, which starts that page with a fake phone.

### 4.3 App

"Confirm" unlocks first, and then goes on as if the user had typed the password:

1. The form calls "Unlock" with the hash of its transaction, and waits for the token.
2. If the form is still there and shows the same transaction, it passes the token to `onConfirm` as the password. It has to be the `onConfirm` of that moment, not the one from when "Confirm" was pressed: if a dApp has sent the same transaction again meanwhile, the old one would answer the old request. Everything after that is as today. Otherwise it does nothing, and the token expires (B6, A12).

So all failures of biometrics stay in the form. `signTransaction` and its callers do not change, apart from one line for A13. A WalletConnect request cannot be rejected by a canceled prompt (A3), and its form is not disabled while the prompt is open (A7).

- `Account` gets `biometricSigning`.
- `AccountsContext` gets functions to turn it on, to turn it off, and to unlock. Each reads the account again if its switch may have changed, also after a `BiometricResetError`.
- The form keeps in its own state whether it shows the button or the password field, as some callers hold on to an old `Account` object.
- It shows a password error of its caller only once a "Confirm" in this form has returned (A6). `TransferAuthentication` clears its error at the start of each attempt (A13). The form cannot detect an old error by itself, as `TransactionSender` passes a new object each time it renders.
- If that "Confirm" used a token, the error means that signing failed, for example because the token had expired (A9). The password field then appears with "That didn't work". Otherwise the user would pass the check and see nothing happen. That the form is still there is no sign of an error, as it also stays for a moment after a success.
- Where the page can be used while the prompt is open, "Use password" works. The form then ignores a late answer, and the token expires.

### 4.4 Screen

**Review form,** if it is on for the account. The form does not check whether biometrics are available, as that may be outdated (A8). If they are not, the attempt fails and leads to the password (B7, B8).

```
        … transaction details …

             Use password

        [ (fingerprint)  Confirm ]
```

"Use password" shows the field of today, with a "Use fingerprint" link. After "canceled", nothing changes. After a failure, the field appears by itself, with the reason as its label (F12):

| Failure | Label |
|---|---|
| Too many attempts (-111, -112). Android only (F16) | Too many attempts. Enter your password |
| Any other `BiometricFailedError`, or a token that did not work (4.3) | That didn't work. Enter your password |
| `BiometricResetError` | The fingerprints on this phone have changed. Enter your password |

**After a `BiometricResetError`,** there is no "Use fingerprint" link, but a checkbox below the field. It is not ticked:

```
             [ Password             ]

             [ ] Turn fingerprint signing back on
                 Everyone whose fingerprint is set up on this phone can then sign
```

If it is ticked, "Confirm" first turns signing with biometrics on with this password, which opens the prompt, and then signs with the password. A wrong password shows as today, and nothing is signed. If the prompt is canceled or fails, nothing is signed either, as "cancel" must never send money (B6). The checkbox is then no longer ticked, and the next "Confirm" signs with the password alone.

**Account settings,** below "Change Password". Shown if the account has a password and the phone supports biometrics. The availability is read again each time the settings open, and when the user comes back to the app (`app:resume`), for example from setting up a finger in the system settings (A8). If no finger or face is set up, the switch is disabled and points to the system settings, like the one of the app lock. If it is on, it can always be turned off:

```
(fingerprint)  Sign with fingerprint                 [ on ]
               Confirm transactions without the password
```

Turning it on opens a small dialog with the password field and this text:

> Everyone whose fingerprint is set up on this phone will be able to sign transactions of this account. Keep your password: you still need it to export the secret key, and whenever the fingerprints on this phone change.

The first sentence matters because phones are shared with partners and children. The second one because a password that is rarely typed is easily forgotten.

If turning it on fails, the dialog stays open and the switch stays off:

| Failure | Text |
|---|---|
| Wrong password | As today |
| Canceled | None |
| Too many attempts (-111, -112) | Too many attempts. Try again later |
| No finger or face is set up (-106) | Set up a fingerprint in the system settings first |
| Any other on an iPhone with Face ID, such as a denied permission (F19) | That didn't work. Try again, or check in the system settings that Sunce is allowed to use Face ID |
| Any other, such as weak face recognition (F8) | That didn't work. Try setting up a fingerprint in the system settings. Some phones do not support signing with biometrics |

**App settings:** the text below the switch of the app lock gets a second sentence, "Signing with a fingerprint is turned on in the settings of each account". People who use the app lock will look there first.

**Texts:** in all 7 languages. iOS says "Face ID" or "Touch ID" instead of "fingerprint", whichever the phone has (F14), and "Face ID / Touch ID" if that is unknown. The prompt names the account: "Sign as {{accountName}}". It goes into `title` on Android and `description` on iOS (F6). Android also gets the text of its cancel button (F13).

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

About the last row: the iframe has the same origin as the outer page and is not sandboxed. Code in it can call the plugin and read `biometric-keys` directly, without our handlers. So "one check gives one signature" (B5), the token, its transaction hash and its 10 seconds guard against mistakes in our own code, not against malicious code. Separating the two pages would help the password as well, but is a task of its own.

So it is a trade of some protection for convenience. That is why it is off by default, and set per account: a savings account can keep asking for the password.

## 6. Tasks

One PR, as the parts are not useful alone.

| Part | Files |
|---|---|
| Sealed copies, handlers, and their unit tests | new `src/App/cordova/bio-signing.ts`, `keystore.ts`, `storage.ts`, `bio-auth.ts`, `app.cordova.ts` there |
| Messages and types | `shared/ipc.ts`, `shared/types/{ipc,keystore,cordova}.d.ts`, `src/Platform/key-store.ts` |
| Account and errors | `src/App/contexts/accounts.tsx`, `src/Generic/lib/errors.ts` |
| Review form. Of its callers, only the login at anchors changes (A13) | `ReviewForm.tsx`, `TransferAuthentication.tsx` |
| Switch and dialog | `src/AccountSettings/components/` |
| Hint in the app settings, Face ID or Touch ID | `src/AppSettings/components/Settings.tsx`, `shared/types/platform.d.ts` |
| Texts | `i18n/locales/*/{account,account-settings,app-settings,generic}.json`, `cordova/package.json` |

**Unit tests,** with a fake plugin, which shares one callback between all calls like the one on Android (F9), and the fake storage of `keystore.test.ts`. That one knows only the key `keys` today, and has to keep the data of each key apart:

- Turn on, unlock, then sign: the signature is valid for the account
- The token works once, only for its account, not for another transaction, not after 10 seconds, and not to export the secret key
- Wrong password: no prompt, and nothing is saved
- A second account uses the same sealing key, and both can sign
- Each row of the failure table in 4.2, with -100, -106 and 3 on both systems, and that turning it on repairs a broken state
- Turning on a second account during a lockout fails, and the first one can still sign afterwards
- After a reset, the other accounts get a `BiometricResetError` too, also if the first one was turned on again
- `biometric-keys` missing or broken: the app starts, and the accounts are there
- Delete an account, create one with the same ID: it cannot sign with the old key (A4)
- Password changed: still works. Password removed: the copy is gone
- **An account that never had the switch on:** deleting it, removing its password and turning the switch off all work (A10)
- The sealed copy cannot be deleted: the account and its password stay
- Prompts: `pause` and `resume` around one neither show the splash screen, nor lock the app, nor reach the UI, whether it is passed, canceled, or open for a minute. If the page was hidden, they do all three
- Prompts on Android: the `resume` of a first prompt arrives when a second one is already open. The second is not canceled, also if it stays open for a minute
- Prompts on Android: the app lock waits for the answer of another prompt. After a lost answer it opens one prompt, not one after the other, although the fake plugin first answers -108 (F9)
- Prompts: `isBiometricAuthAvailable` gets its answer during an iOS lockout, with its two calls (A8)
- Prompts: a second one is not opened, `isAvailable` waits, the app lock goes first, after a lost answer the next one works, and `"biometric_success"` in place of the sealing key deletes nothing
- **All calls to the plugin pass the options of F3, F4, F5 and F10.** A missing one goes unnoticed in normal use

Stories for the review form with biometrics on, after a reset, and with a token that did not work. There is no DOM in the unit tests, so whether the form drops the token (B6, A12) is checked by hand. The end-to-end tests run the web build, which has no biometrics, so they only check that nothing changed there.

**By hand, before release.** The unit tests cannot cover this, and the plugin's behavior is only known from its source:

| Check | Android | iOS |
|---|---|---|
| Turn on, sign, cancel, turn off | ✓ | Face ID and Touch ID |
| Add a finger or face, then sign (B8) | ✓ | ✓ |
| The same with the switch on for two accounts. Turn it back on from the review screen, and wait some seconds before touching the sensor. The transaction is signed | ✓ | ✓ |
| Fail until the system blocks it (B7) | ✓ | ✓ |
| Leave the prompt alone until it goes away. Nothing is signed, and no error appears (B6, F18) | ✓ | ✓ |
| Let a dApp send a second WalletConnect request while the prompt for the first one is open, then pass the check. Nothing is signed or sent (B6, A12) | ✓ | ✓ |
| App lock on: sign, then lock and open the app with the PIN (B13, F5) | ✓ | ✓ |
| App lock on: cancel the prompt. The app does not lock (B13) | ✓ | ✓ |
| App lock on: leave the app while the prompt is open, and come back after a minute. The app locks (B13) | ✓ | ✓ |
| Rotate the phone while the prompt is open | ✓ | ✓ |
| Remove the screen lock, set it up again, then sign (F11) | ✓ | ✓ |
| Remove all fingers or faces, then sign (F17) | ✓ | ✓ |
| Set up the first finger or face while the account settings are open, and come back. The switch can be used (A8) | ✓ | ✓ |
| Deny the Face ID permission. The dialog says where to allow it (F19) | - | ✓ |
| A phone with weak face recognition only (F8) | ✓ | - |

Rotation is a risk on Android: from its source, the plugin does not open its prompt again if its screen is created again. Its empty screen then probably covers the app until the user presses "Back", which counts as canceled. Signing has to work after that.

**Before building anything,** as a step of its own, try F3, F7, F11, F15, B8, two prompts in a row on Android, and leaving the app with the prompt open (B13) on one phone of each kind. The design depends on them:

| Expected | Otherwise |
|---|---|
| iOS answers -113 after a face or finger was added | If it is -102, B8 would never happen, and turning the switch on again would fail as long as any sealed copy is left. Then, after a -102 on iOS, ask `isAvailable` of the plugin, not our `isBiometricAuthAvailable`, which also says "available" during a lockout (A8). If the plugin says "available" or -106, treat it as a `BiometricResetError`. If not, it is a lockout (-100) or a denied permission (-101), and the copy stays. At worst, some failed attempts turn the switch off without need |
| On iOS, the app survives being left with the prompt open, and locks when the user comes back (F15) | Our own version of the plugin, which loads the secret in the background |
| On Android, `pause` always arrives before the answer of its prompt, unless the prompt was not opened at all | The rules for `resume` and for an early -108 in 4.2 need another sign that a prompt is open. Open |
| `visibilitychange` fires when the app is left, but not when only the prompt opens | B13 needs another sign that the user has left. Open |

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **Sealed copy of the secret key** | **Chosen.** The password is stored nowhere, one check gives one signature, and changing the password breaks nothing |
| Store the password behind biometrics, and fill it in | Less code, as only the review form changes. But people use passwords elsewhere too, it is outdated after each change, and code in the UI could keep it |
| One handler that unlocks and signs | The secret key would not stay in memory between two messages. But all three callers of A1 would have to handle the errors of biometrics, and WalletConnect's form is disabled meanwhile (A3, A7) |
| Yes-or-no check like the app lock | No real protection, see section 1 |
| Turn it on for everyone who uses the app lock | The app lock accepts the PIN and guards viewing, not spending. It would lower the protection of all accounts without asking, and needs each password once anyway |
| One switch for all accounts | Needs the password of each account at once, and savings could not be kept apart |
| Remember the password for some minutes | Works on desktop too, but whoever holds the unlocked phone can sign |
| Keep the sealed copy in the account's public data | Less code, and it is deleted with the account. But each switch and each reset would rewrite the store that holds the wallet's keys, and the UI would see the sealed copies |
| Another plugin, or our own | Only if the checks in section 6 fail |

## 8. Decisions

Agreed on 2026-12-25:

1. **Independent of the app lock.** The switch is offered whether or not the app lock is on, and neither changes the other.
2. **Not offered on the review screen for now.** Something like "Use fingerprint next time" below the password field would be found by more people, but it adds a second way to turn it on, with its own failures in the middle of a payment. Can be added if the switch is not found.

Changed on 2026-12-26, after a review:

3. **Turning it back on is offered on the review screen (B8).** Unlike in decision 2, the user has used it before and is typing the password anyway. If it fails, the payment only needs another "Confirm".
4. **A changed finger or face turns it off account by account,** at the next attempt of each, instead of for all at once. Otherwise only one account would get the offer of decision 3. Until then, the switch of the others still says "on".
5. **Unlocking and signing are two steps,** see 4.3 and section 7.
6. **The sealed copies have their own store,** see 4.1 and section 7. The wallet's main store is never written by this feature.
7. **Whether a prompt locks the app no longer depends on the 750 ms,** but on whether the user left the app while it was open, see "Prompts" in 4.2. With the clock, a slow phone could get stuck on the splash screen (A11).

Changed on 2026-12-29, after another review:

8. **An unlock belongs to one transaction,** not only to one account, see 4.2 and 4.3. A prompt can stay open for a while, and the screen behind it can change meanwhile (A12).

Changed on 2026-12-30, after another review:

9. **Prompts on Android never overlap,** and each `resume` counts only for the prompt it belongs to, see "Prompts" in 4.2. Otherwise turning it back on could cancel its own second prompt, and the app lock could open prompts without end (F9).
10. **The UI does not notice a prompt,** unless the user leaves the app while it is open. Otherwise even a canceled prompt could hold up the next payment (A14).
