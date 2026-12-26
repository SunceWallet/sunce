# Signing with a fingerprint or Face ID

Status: draft of 2026-12-25, no open questions. Not started. For [SunceWallet/sunce#419](https://github.com/SunceWallet/sunce/issues/419).
Written against `5fe0ebd2`. Nothing in here was tried on a device yet, see section 6.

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
| B1 | Biometrics are set up on the phone, and the account has a password | The account settings open | There is a switch for signing with biometrics. It is off by default |
| B2 | The switch is off | The user turns it on | The app asks for the password, then for biometrics. Only if both succeed is it on |
| B3 | The switch is on | The user turns it off | It is off at once, and the sealed copy is deleted |
| B4 | It is on | A transaction is reviewed | No password field. "Confirm" has a fingerprint icon, and there is a "Use password" link. The prompt does not open by itself, so that the user reads the transaction first |
| B5 | - | The user presses "Confirm" and passes the check | The transaction is signed and goes on as today. One check gives one signature |
| B6 | The prompt is open | The user cancels it | Nothing is signed or sent, and the review screen stays as it was. A WalletConnect request is not rejected |
| B7 | - | The check fails, or the system blocks it after too many attempts | The password field appears with the reason. "Use fingerprint" leads back |
| B8 | It is on | A finger or face is added on the phone | The next attempt says so and asks for the password. The switch is off for all accounts of the device |
| B9 | It is on | The user changes the password | It stays on |
| B10 | It is on | The password is removed, or the account is deleted | The sealed copy is deleted too |
| B11 | It is on | The secret key is exported, or the password is changed or removed | This still needs the password |
| B12 | The phone's PIN is known, but not the password | - | It is not enough to sign. The PIN is not offered as a fallback, and adding a finger leads to B8 |
| B13 | The app lock is on | A transaction is signed with biometrics | The app does not lock itself because of the prompt, and unlocking with the PIN still works afterwards |
| B14 | - | The app lock is turned on or off | Signing with biometrics stays as it is, and the other way round |

B4 to B8 apply wherever the review form is used: own transactions, multi-signature requests, pasted and SEP-7 transactions, WalletConnect, and the login at anchors.

### Non-goals

- Desktop and web. Biometrics are reported as unavailable there, so nothing changes. They would need another technique (Touch ID in Electron, passkeys in browsers)
- Accounts without a password. They sign without any check today
- One check for several signatures
- Biometrics for anything in B11
- Turning it on from the review screen, see decision 2

## 3. Findings

### The app

| # | Finding | Where |
|---|---|---|
| A1 | All signing with a password goes through one form and one function | `ReviewForm.tsx`, and `signTransaction` in `src/Generic/lib/transaction.ts`. It has three callers: `TransactionSender`, `WalletConnectHandler`, `useTransferState` |
| A2 | On phones, the signing itself runs in the outer page, not in the iframe with the UI | `src/App/cordova/keystore.ts` |
| A3 | A caller that gets an error other than a wrong password gives up. WalletConnect even rejects the request | `WalletConnectHandler.tsx`, `submit` |
| A4 | IDs of deleted accounts are used again | `createNextID` in `accounts.tsx` takes the highest ID plus one |
| A5 | The system prompt pauses and resumes the Android app, which would trigger the app lock | `onResume` in `app.cordova.ts`. The test prompt already avoids it with `refreshLastNativeInteractionTime()` |
| A6 | `TransactionSender` keeps the last password error when the dialog closes | It would show for the next transaction, and hide the fingerprint button there |

### The plugin

`cordova-plugin-fingerprint-aio` 5.0.3, the version in `cordova/package-lock.json`. Read from its source, as the README does not mention most of this.

| # | Finding | Consequence |
|---|---|---|
| F1 | `show`, which the app lock uses, only returns success. `registerBiometricSecret` and `loadBiometricSecret` store and return a text, protected by the Android Keystore or the iOS Keychain | Use the latter two |
| F2 | It holds one secret per app, and has no function to delete it | Store a sealing key instead of passwords. Left over, it opens nothing |
| F3 | `invalidateOnEnrollment` is off by default. On iOS, the phone's passcode is then enough | Always pass `true` (B8, B12) |
| F4 | Without `disableBackup: true`, Android offers the PIN after "Cancel". The plugin then reports success, with `"biometric_success"` in place of the secret | Always pass `true` |
| F5 | **On Android, options stay set for later calls.** After a prompt with `disableBackup: true`, the app lock would lose its PIN fallback, and it repeats until it succeeds. Someone whose finger is not recognized could not open the app | `bioAuthenticate()` must pass `disableBackup: false` itself (B13) |
| F6 | An empty text does not reset such an option either | Never pass a `description` on Android, as the app lock would show it |
| F7 | iOS stores the secret without a prompt | Load it once right after storing, so that the Face ID permission is asked for in the settings, not at the first payment |
| F8 | On Android, `isAvailable` also accepts weak face recognition, which cannot protect a key | Turning it on fails there. Show the error and leave the switch off |
| F9 | Only one call at a time gets an answer | Never open two prompts at once |

Error codes: -108 and -109 are "canceled", -113 is "no secret". The latter is also the answer after a finger was added.

## 4. Design

### 4.1 Storage

- **Sealing key:** `nanoid(32)`, 192 random bits, stored with `registerBiometricSecret`.
- **Sealed copies:** a second store of the `key-store` library, the one that already encrypts the accounts. It is saved in the secure storage under the new key `biometric-keys`, with the account ID as key ID and the sealing key as password. One iteration is enough, as there is no weak password to stretch. So signing is also faster than with the password.

`initKeyStore` gets the storage key and the iterations as parameters, so both stores share its queue and its handling of failed writes. Registering the handlers moves out of it.

The existing store does not change, so there is no migration, and an older version of the app keeps working.

### 4.2 Outer page

A new file `src/App/cordova/bio-signing.ts` with these handlers:

**Turn on** (`EnableBiometricSigning`: account ID, password, prompt text)

1. Decrypt the secret key with the password. If that fails, it is the wrong password.
2. If there are sealed copies, load the sealing key. If the user cancels, stop.
3. If there are none, or loading failed for any other reason, register a new sealing key and drop the old copies, which nothing can open anymore. On iOS, load it once (F7).
4. Save the sealed copy.

Because of step 3, turning it off and on again repairs any broken state.

**Turn off** (`DisableBiometricSigning`: account ID): delete the sealed copy. No prompt.

**Sign** (`SignTransactionWithBiometrics`: account ID, XDR, prompt text)

1. Load the sealing key, which opens the prompt.
2. Decrypt the copy, and check that it belongs to the public key of the account.
3. Sign with the code that `SignTransaction` uses, and return the XDR.

| Failure | Error | Effect |
|---|---|---|
| Canceled (-108, -109) | `BiometricCanceledError` | None |
| No secret (-113), no copy, or it cannot be decrypted or does not match | `BiometricResetError` | All sealed copies are deleted |
| Anything else, such as too many attempts | `BiometricFailedError` | None. The copies stay |

**Changes to existing handlers:**

- `RemoveKey` deletes the sealed copy first. Because of A4, a new account could otherwise sign with the key of a deleted one. The check in step 2 is a second safeguard.
- `SaveKey` deletes it if the account has no password afterwards (B10). Otherwise it stays, as the secret key is the same (B9).
- `GetPublicKeyData` adds `biometricSigning`, which says whether there is a sealed copy. It is always derived, never read from the saved data, so the two cannot disagree. Desktop and web leave it out, which means off.
- All prompts call `refreshLastNativeInteractionTime()` before and after (A5).
- `bioAuthenticate()` passes `disableBackup: false` (F5).

### 4.3 App

- `Account` gets `biometricSigning`. If its `signTransaction` is called with `null` as password, it uses biometrics when they are on, and otherwise fails as today. The signatures of all functions stay the same.
- `signTransaction` in `src/Generic/lib/transaction.ts` lets such an account through without a password.
- The three callers of A1 treat the new errors like a wrong password, with a shared `isSigningAuthError()`. So they hand them to the form instead of giving up (A3, B6).
- `TransactionSender` passes the error itself instead of only its text, so that the form can tell them apart. It clears it when a new review starts (A6).
- `AccountsContext` gets functions to turn it on and off, and one to read the accounts again. The form calls the last one after a `BiometricResetError`, so that the switches are right.

### 4.4 Screen

**Review form,** if it is on for the account and biometrics are set up on the phone:

```
        … transaction details …

             Use password

        [ (fingerprint)  Confirm ]
```

"Use password" shows the field of today, with a "Use fingerprint" link. After a failure, the field appears by itself, with the reason as its label. After "canceled", nothing changes.

**Account settings,** below "Change Password". Only shown if the account has a password and biometrics are set up:

```
(fingerprint)  Sign with fingerprint                 [ on ]
               Confirm transactions without the password
```

Turning it on opens a small dialog with the password field and this text:

> Everyone whose fingerprint is set up on this phone will be able to sign transactions of this account. Keep your password: you still need it to export the secret key, and whenever the fingerprints on this phone change.

The first sentence matters because phones are shared with partners and children. The second one because a password that is rarely typed is easily forgotten.

**Texts:** in all 7 languages. As with the app lock, iOS says "Face ID / Touch ID" instead of "fingerprint". The prompt names the account: "Sign as {{accountName}}". It goes into `title` on Android and `description` on iOS (F6).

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
| Malicious code inside the app | Can read the password as it is typed, then sign at will | Needs a check for the sealing key. No better protected after that, as the iframe is not sandboxed |

So it is a trade of some protection for convenience. That is why it is off by default, and set per account: a savings account can keep asking for the password.

## 6. Tasks

One PR, as the parts are not useful alone.

| Part | Files |
|---|---|
| Sealed copies, handlers, and their unit tests | new `src/App/cordova/bio-signing.ts`, `keystore.ts`, `storage.ts`, `bio-auth.ts`, `app.cordova.ts` there |
| Messages and types | `shared/ipc.ts`, `shared/types/{ipc,keystore,cordova}.d.ts`, `src/Platform/key-store.ts` |
| Account and errors | `src/App/contexts/accounts.tsx`, `src/Generic/lib/{transaction,errors}.ts` |
| Review form and its callers | `ReviewForm.tsx`, `TransactionSender.tsx`, `WalletConnectHandler.tsx`, `TransferAuthentication.tsx` |
| Switch and dialog | `src/AccountSettings/components/` |
| Texts | `i18n/locales/*/{account,account-settings,generic}.json`, `cordova/package.json` |

**Unit tests,** with a fake plugin and the fake storage of `keystore.test.ts`:

- Turn on, then sign: the signature is valid for the account
- Wrong password: no prompt, and nothing is saved
- A second account uses the same sealing key, and both can sign
- Each row of the failure table in 4.2, and that turning it on repairs a broken state
- Delete an account, create one with the same ID: it cannot sign with the old key (A4)
- Password changed: still works. Password removed: the copy is gone
- **All calls to the plugin pass the options of F3, F4 and F5.** A missing one goes unnoticed in normal use

A story for the review form with biometrics on. The end-to-end tests run the web build, which has no biometrics, so they only check that nothing changed there.

**By hand, before release.** The unit tests cannot cover this, and the plugin's behavior is only known from its source:

| Check | Android | iOS |
|---|---|---|
| Turn on, sign, cancel, turn off | ✓ | Face ID and Touch ID |
| Add a finger or face, then sign (B8) | ✓ | ✓ |
| Fail until the system blocks it (B7) | ✓ | ✓ |
| App lock on: sign, then lock and open the app with the PIN (B13, F5) | ✓ | ✓ |
| Rotate the phone, or leave the app, while the prompt is open | ✓ | ✓ |
| Remove the screen lock, set it up again, then sign | ✓ | ✓ |
| Deny the Face ID permission | - | ✓ |
| A phone with weak face recognition only (F8) | ✓ | - |

Rotation is a risk on Android: from its source, the plugin may never answer if its screen is created again. If so, the form has to stay usable while it waits.

Try F3, F7 and B8 on one phone of each kind **before** building the UI. The design depends on them.

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **Sealed copy of the secret key** | **Chosen.** The password is stored nowhere, one check gives one signature, and changing the password breaks nothing |
| Store the password behind biometrics, and fill it in | Less code, as only the review form changes. But people use passwords elsewhere too, it is outdated after each change, and code in the UI could keep it |
| Yes-or-no check like the app lock | No real protection, see section 1 |
| Turn it on for everyone who uses the app lock | The app lock accepts the PIN and guards viewing, not spending. It would lower the protection of all accounts without asking, and needs each password once anyway |
| One switch for all accounts | Needs the password of each account at once, and savings could not be kept apart |
| Remember the password for some minutes | Works on desktop too, but whoever holds the unlocked phone can sign |
| Another plugin, or our own | Only if the checks in section 6 fail |

## 8. Decisions

Agreed on 2026-12-25:

1. **Independent of the app lock.** The switch is offered whether or not the app lock is on, and neither changes the other.
2. **Not offered on the review screen for now.** Something like "Use fingerprint next time" below the password field would be found by more people, but it adds a second way to turn it on, with its own failures in the middle of a payment. Can be added if the switch is not found.
