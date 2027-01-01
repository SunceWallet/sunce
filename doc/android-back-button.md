# The back button of Android closes what is on top

Status: revision 1, approved on 2026-12-31. Built and checked on an emulator with Android 15, except for WalletConnect requests (B5). For [SunceWallet/sunce#265](https://github.com/SunceWallet/sunce/issues/265), "Inconsistent Back Action Behavior on Some Pages".
Written against `dd328918`. [A page for other accounts](transactions-with-address.md) builds on this.

## 1. Summary

**Problem.** In "Saved Addresses" and "Hidden Senders", the back button of Android does not close the list. It moves the page behind it from the account to the list of accounts. The same happens with everything else that is open but not in the URL, such as the address picker in "Send".

**Proposal.**

1. The back button closes the dialog or menu on top. Only if none is open, it goes up one page.
2. "Saved Addresses" and "Hidden Senders" get URLs, like the other screens of an account.

The first part alone fixes the issue. The second is for the page for other accounts, which has to lead back to "Saved Addresses". It also makes the back button of a browser close these lists, and a reload keep them open.

## 2. Requirements

| # | Given | When | Then |
|---|---|---|---|
| B1 | "Saved Addresses" or "Hidden Senders" is open | Back | The account is shown |
| B2 | Something is open on top of another screen: a contact in the editor, the address picker, a dropdown, the review of a payment | Back | Only that closes. What was entered below it is still there |
| B3 | "Custom Fields" with unsaved changes | Back | It asks whether to discard them, as the arrow in the header does |
| B4 | No dialog is open | Back | The same page as with the arrow in the header, see 4.3 |
| B5 | A dialog that needs an answer: the terms, a WalletConnect or `web+stellar:` request | Back | Nothing happens. The page behind it does not change either |
| B6 | "Saved Addresses" or "Hidden Senders" is open | The page is reloaded, or the user goes back in the browser | After a reload it is still open. Going back closes it |

### Non-goals

- URLs for the editor, the pickers and the settings of "Saved Addresses"
- Leaving the app with the back button. On the list of accounts it does nothing, as today
- Closing a dialog with the back button of a browser, if the dialog has no URL

## 3. Findings

| # | Finding | Evidence |
|---|---|---|
| F1 | The back button only looks at the URL | `AndroidBackButton.tsx` opens `routeUp(pathname)`. For `/account/1`, that is the list of accounts |
| F2 | Every dialog, menu and dropdown already closes with Escape, and only the one on top | They are all built on `Modal` of Material UI. It calls the same `onClose` that the dialog has for its arrow. Exception: F4 |
| F3 | While one of them is in the page, it is a child of `<body>` with `role="presentation"` | `Modal.js`, version 4.5.1. The last one is on top |
| F4 | For asset details, Escape and the arrow differ | Escape leads to "Assets & Balances", the arrow to the previous page. Today the back button leads to the account |
| F5 | Six dialogs have no `onClose`, so Escape does nothing | One in `TermsAndConditionsDialog`, two in `StellarUriHandler` and three in `WalletConnectHandler`. See B5 |
| F6 | `routeUp` and the arrow disagree on some pages without a dialog | See 4.3 |
| F7 | `openHiddenSenders` is only used by the menu of the account | `openSavedAddresses` is also used by "Send", custom assets and the details of a transaction |

**This was tried** in a rough version of the app, in Chrome on a Mac, against the fake servers of the end-to-end tests. The press was simulated with the message that the Android app sends:

| Case | Result |
|---|---|
| "Saved Addresses" or "Hidden Senders", editor, back, back | The list, then the account |
| "Saved Addresses", reload, back | Still open after the reload, then the account |
| Payment details, editor for the address, back, back | The details, then the account |
| "Send": back in the address picker, the asset dropdown and the review | Only that closes. After the review, the amount is still there |
| Menu of the account, QR reader | Closes, the account stays |
| Asset details, "Add asset" after a reload | "Assets & Balances", then the account |
| "Custom Fields" with unsaved changes | Asks. Another press closes the question, and the changes are still there |
| Two presses within a few milliseconds | One dialog closes, the second press is lost |

Not tried: a phone or an emulator, and the dialogs in F5.

## 4. Design

### 4.1 Close what is on top

`AndroidBackButton` sends Escape to the last dialog. If there is none, it goes up one page:

```ts
const dialogs = document.querySelectorAll('body > [role="presentation"]')

if (dialogs.length > 0) {
  // Every dialog and menu closes with Escape, if it can be closed at all
  dialogs[dialogs.length - 1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
} else {
  router.history.push(routeUp(router.location.pathname, router.location.search))
}
```

No dialog has to be changed, and new ones work by themselves. Dialogs with a URL take the same way, as their `onClose` changes the URL.

A dialog stays in the page while it fades out. A press in that time is lost, rather than moving the page behind it.

### 4.2 URLs for the two lists

| URL | Screen |
|---|---|
| `/account/1/saved-addresses` | "Saved Addresses" |
| `/account/1/hidden-senders` | "Hidden Senders" |

- **`AccountView`** shows them like "Custom Fields": a `Dialog` that is open while the URL matches, and `closeDialog`.
- **`DialogsContext`** keeps `openSavedAddresses`, which pickers and the editor for a single address need. Its part for hidden senders goes away (F7), and so do the three `is…Opened` values, which nothing reads.

### 4.3 Up one page

`routeUp` gets the query as a second parameter, and these rules:

| Page | Today | New, as the arrow does |
|---|---|---|
| `/settings/…` | List of accounts | `/settings` |
| `/settings/wallet-connect?account=1` | List of accounts | `/account/1` |
| `/account/1/settings/signers/details` | `/account/1/settings` | `/account/1/settings/signers` |

The arrows of `AppSettingsView` and `AccountView` then use `routeUp` as well, instead of rules of their own. So the two cannot drift apart again. `AccountView` keeps its special case for the backup of a new account.

The rule for `manageAccountAssets` in `routeUp` can go. An earlier rule always matches first.

## 5. Limits

- **The selector depends on Material UI 4** (F3). Version 5 has the same structure, but an upgrade has to check it.
- **While a new account is backed up,** the back button leads to the choice of how to add an account, and the arrow one step back. This is as today.

## 6. Task

One PR:

| Part | Files |
|---|---|
| Back button | `src/App/components/AndroidBackButton.tsx` |
| URLs, `routeUp`, and its unit tests | `src/App/routes.ts`, new: `src/App/routes.test.ts` |
| The two lists, the arrow | `src/Account/components/AccountView.tsx` |
| The arrow of the settings | `src/AppSettings/components/AppSettingsView.tsx` |
| Remove what is no longer used | `src/App/contexts/dialogs.tsx` |
| End-to-end tests | new: `e2e/back-button.spec.ts` |

**Unit tests:** `routeUp` for each row in 4.3, and for the pages that stay as they are.

**End-to-end tests** use the web build, which has no `AndroidBackButton`. They press Escape instead, which covers everything but the few lines in 4.1:

- Both lists: open, editor, Escape, Escape (B1, B2)
- Both lists: reload, and back in the browser (B6)
- "Send": Escape in the address picker and in the review, with the amount still there (B2)

**On a phone or an emulator,** by hand: B1 to B5.

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **Send Escape to the dialog on top** | **Chosen.** One place, and it covers all dialogs |
| URLs for everything that can be open | Pickers return a value to the form that opened them, which a URL cannot do. And every new dialog could bring the bug back |
| Only URLs for the two lists | The editor and the pickers would still have the bug |
| Each dialog registers a function to close it | The same result with a change to about 40 dialogs and menus, and a new one can forget it |
| `history.goBack()` | Closing a screen adds an entry to the history, so "back" could open it again |

## 8. Decisions

Agreed by approving this document:

1. **Requests that need an answer ignore the back button** (B5). Closing them would reject the request, and a press by accident should not do that.
2. **From asset details, back leads to "Assets & Balances"** (F4), not to the account.
3. **The settings follow the arrow** (4.3). The issue does not name them, but it is the same inconsistency.
