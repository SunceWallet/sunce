# A page for other accounts

Status: revision 7, approved on 2027-01-01. Built, but the back button (A14) is not checked on a phone yet. For [SunceWallet/sunce#73](https://github.com/SunceWallet/sunce/issues/73), "Show all transactions to a given address". The issue has no description, so the requirements below are our reading of it.
Checked against `530e7859`. Builds on [saved history](offline-first-data-layer.md) (section 6.6), [grouped order trades](group-trades-in-history.md) and [the back button of Android](android-back-button.md), which is done.

Revision 7: the search no longer pauses, and reads the saved history in larger steps (A6, 4.3). Addresses that open the page have a chevron instead of an underline (4.6).

Revision 6: contacts are saved and edited with an icon in the header of the page, no longer with a button at the bottom (4.5). The icon next to an address in the details of a past transaction goes away, as the page replaces it (A15, F12, 4.6).

Revision 5: closing the page also leads back to a transaction that the history leaves out (A14, F11, 4.4), and the fake servers of the tests need an address lookup (6).

Revision 4: closing the page leads back to where it was opened, which is the transaction or "Saved Addresses" (A14, 4.4). Before, it always led to the history.

Revision 2 narrowed the history of the own account down to one address. Now the address gets a page of its own. Which transactions match, their amounts and how they load (4.1 to 4.3) did not change.

## 1. Summary

**Problem.** To see what was paid to somebody, the user has to scroll through the whole history and pick out the rows. Paying them again means copying their address and pasting it.

**Proposal.** A page for an account that is not the user's own. It shows who it is and all transactions with them, and has buttons to send to them and to save them as a contact. There are two ways to get there:

1. **From a past transaction:** tap an address in its details.
2. **From "Saved Addresses" in the menu:** tap a contact, or paste any address.

**Try it:** [clickable prototype](https://claude.ai/artifact/7ppG2X3skmyh3FCuH5nfex) with notes on each screen. Its data is made up.

## 2. Requirements

| # | Given | When | Then |
|---|---|---|---|
| A1 | The details of a past transaction, also one with several addresses | The user taps an address | Its page opens. The address of the account that is open is copied, as today |
| A2 | "Saved Addresses", opened from the menu | The user taps a contact, or pastes an address that is not saved and taps the row it gives | Its page opens |
| A3 | The page | - | It has the transactions between the two accounts in both directions, newest first, also those that the spam filters or "hidden senders" would leave out |
| A4 | One transaction paid several addresses | The page of one of them is open | The row has only that address and its amount. The details still show the whole transaction |
| A5 | A transaction by X paid this account and also Y | The page of Y is open | It is not in there, as nothing went between the account and Y |
| A6 | Matches are older than what is loaded | - | Older history loads until they fill the screen, or there are no more |
| A7 | Any state of the search | - | The end of the list says how far back it went. "No transactions with this address" only shows once no older history is available |
| A8 | The page is open | A transaction with that address arrives | It appears at the top |
| A9 | The page | The user taps "Send" | "Send" opens with the recipient filled in. Once the payment is sent, or "Send" is closed, the page is back |
| A10 | The page of an address that is not saved | The user taps the person-plus icon and enters a name | The page is back, with the name as its title and a pencil in place of the icon |
| A11 | Something was opened from the page: a transaction, "Send" or the contact | The user closes it, or uses the back button of Android | The page is back |
| A14 | The page was opened from a transaction or from "Saved Addresses" | The user closes it, or uses the back button of Android | That transaction or "Saved Addresses" is back, also if the history leaves the transaction out. Closing that as well shows the history where the user left it |
| A12 | Offline | - | What is saved on the device is searched, and the end of the list says how far back that goes |
| A13 | A transaction is being reviewed or signed | The user taps an address | It is copied, as today |
| A15 | An address that is not saved, in a payment | - | In the details of a past transaction, it has no icon to save it. While reviewing or signing, it has one, as today |

The back button of a browser goes through the pages as they were visited, as it does today. After A1 it opens the details again.

### Non-goals

- **Balances of the other account.** They come later: `useLiveAccountData` already loads any account, and there is room for them below the address. Until then, "Inspect" leads to them
- Search by memo, amount, asset or date
- Totals per address. They would be wrong until all of the history is loaded
- Trades with somebody's orders. The history does not know the other side of a trade
- Choosing between sent and received. The arrows show it
- Names of known accounts, such as exchanges, as the title

## 3. Findings

| # | Finding | Evidence |
|---|---|---|
| F1 | Horizon cannot filter by the other side of a payment | `/accounts/{id}/payments` and `/transactions` only take a cursor, an order and a limit. So the app has to read the history and filter it |
| F2 | "All" means about 13 months | The oldest history of the default servers, see section 3.2 of the data layer spec. Older transactions are only there if this device has saved them |
| F3 | Most histories are short | 60 EURMTL holders: 46 transactions (median), 465 (90th percentile), see section 4 of the data layer spec |
| F4 | Reading 50 older transactions takes about 1.2 s and 0.9 MB | Six pages in a row on `horizon.stellar.org`, 2026-12-25: 1.13 to 1.37 s. **The next one got status 429.** A single run, so where the limit is stays unknown |
| F5 | A 429 affects more than the search | The app then avoids that server for at least 30 s (`horizon-client.ts`). Live updates and payments use the same servers |
| F6 | Most transactions are batch payments | On average 84 operations, and only 5% were sent by the account itself, see section 4 of the data layer spec. So "the address is somewhere in the transaction" would match strangers, see A5 |
| F7 | Filtering the loaded rows is cheap | 8.5 ms for 1,000 transactions with 84 operations each (Node on a Mac). Phones were not measured |
| F8 | `getExactAmounts` does not know who an amount went to | With only the effects of Bob's payment, the amount is right, but the addresses are still all of the transaction: "To Carol + 1 more" |
| F9 | One component draws the addresses in the details | `CopyableAddress`. It is also used while signing and in the header of the account, where it has to keep copying |
| F10 | Most of the page exists | `PaymentDialog` takes a recipient, `openSavedAddresses` opens the editor for one address or calls back with the contact that was picked, and `TransactionList` has the rows and their details |
| F11 | The history only opens the details of rows that it shows | `TransactionList` looks up the hash from the URL in the filtered rows. So the details of a transaction that the spam filters or "hidden senders" leave out do not open, and the history shows instead. The page has such transactions (A3), and can be opened from one |
| F12 | An icon next to an address already saves it, but rarely | `AddAddressButton` in `Operations.tsx`, only in payments. Swaps, account creations and the source of the transaction do not have it. It is about 14 px wide, has no label, cannot be reached with the keyboard, and is gone once the address is saved |

**The page was tried** in a rough version of the app (based on `46ab685d`), against the fake servers of the end-to-end tests, in Chrome on a Mac:

| Case | Result |
|---|---|
| Details of a payment to two addresses, then a tap on one of them | Its page opens. The row has only its own amount and address |
| Page, details of a transaction, close | The page is back |
| Page, "Send", confirm | The recipient was filled in. The page is back, with the payment on top |
| Page, "Save", enter a name | The name is the title |
| "Saved Addresses" in the menu, tap a contact | The page opens |
| The only match is the oldest of 120 transactions | Found, and the end reached, 0.5 s after opening the page |
| 700 transactions without a match | Pauses after about 250 more, which took 5 requests for older pages |
| The history stays open behind the page | It requested no older page a second time, neither while the page was open nor after closing it |

The matching and loading were also tried in the version for revision 2: 3 and then 40 new transactions arrived with none missing and none twice, and "Load more" went on for as many again.

Saving was still a button at the bottom in that version.

Not tried: the icon in the header, the way back to where the page was opened (A14), the back button of Android on this page, a pasted address, `M…` and `alice*example.org`, offline, and phones.

## 4. Design

### 4.1 Which transactions match

A pure function returns the other sides of one operation, as base accounts (`G…`):

| Operation | Other side |
|---|---|
| Payment, path payment, account creation | The destination if this account sent it, the sender if this account received it |
| Account merge | The same |
| Creating a claimable balance | The claimants if this account created it, otherwise its creator if this account is a claimant |
| Anything else, a payment to self, or one between two others | None |

A transaction matches if one of its operations has the address as other side. If none of them has any other side, and the transaction was sent by somebody else, that sender counts. This covers the likes of a trustline that an issuer has authorized.

Muxed addresses (`M…`) are compared by their base account. Trades of open orders never match.

### 4.2 Amounts

If the transaction has only one other side, its row stays as it is. Otherwise the row gets its own `exactPaymentSummary` (A4):

- **Amounts:** `getExactAmounts` with only the effects of the matching operations, as each effect has its position. For this, the rows in `accountTransactionsCache` have to keep their `effects`.
- **Address:** `publicKeys` is set to the address of the page (F8).
- **Nothing left:** if the amounts cancel out, the summary is an empty list. If it were missing, the row would fall back to the amounts of the whole transaction.

`payments` stays as it is, so the details show the whole transaction.

### 4.3 Loading

The page has no history of its own. It filters the one that is loaded already for the account, so new transactions, a replaced list and duplicates are handled as today (A8).

- **`useFilteredTransactions`** also returns the function that loads one page, and all loaded rows. Here it gets a filter that lets everything through, as its own job is to keep out spam.
- **`LoadMoreTransactionsListItem`** decides when to load, as today: one page at a time, while the end of the list is in view. Here it watches the oldest *loaded* row instead of the oldest *shown* one, as many pages add no match. The history keeps watching the oldest shown one.
- **The page gets the address as its `key`,** so that it starts counting again for each address.

**No limit.** The history pauses after 20 loads in a row, but the search goes on until the matches fill the screen, a load fails, or the page is closed or covered. Opening the page asks for these transactions, so it should not take more taps. With the limit, it also paused after about 300 transactions if all of them were saved on the device.

**Saved history** is read up to 200 transactions at a time, instead of 15. Searching 2,000 of them took 0.9 s instead of 2.9 s (fake servers, one operation each, Chrome on a Mac). Decoding adds about 0.5 ms for a transaction with 77 operations. Phones were not measured.

**The price:** the first search of a long history downloads all of it. 600 transactions of a busy account took 15 s and 2.7 MB compressed, without a 429 (`horizon.stellar.org`, 2027-01-01, a single run). If a server does answer with 429, the next one is asked, as for any request (F5). What was loaded is saved, so the next search does not download it again.

**If a load fails,** the error shows as today, and "Load more" tries again. Nothing repeats by itself.

**After closing,** the loaded rows stay in the history, as if the user had scrolled that far. With 2,000 of them, closing the page took about 0.85 s on a Mac.

### 4.4 Address in the URL

The page is open while the URL has `?with=`:

| URL | Screen |
|---|---|
| `/account/1?with=G…` | The page |
| `/account/1/tx/<hash>?with=G…` | Details of a transaction, over the page |
| `/account/1/send?with=G…` | "Send" with the recipient filled in, over the page |

`from` is where the page was opened, without the account. It is either `tx/<hash>` or `saved-addresses`:

| URL | Closing the page opens |
|---|---|
| `/account/1?with=G…&from=tx/<hash>` | `/account/1/tx/<hash>`, the details of that transaction |
| `/account/1?with=G…&from=saved-addresses` | `/account/1/saved-addresses` |
| `/account/1?with=G…` | `/account/1` |

- **Closing** the details or "Send" over the page keeps the query, which leads back to the page (A9, A11). Closing the page drops the query and opens `from` (A14).
- **The path always starts with the account that is open.** So whatever is in `from`, it cannot lead out of it. If it is unknown, the account shows.
- **One step is remembered.** From the page of Bob to a transaction, and from there to Carol: back leads to that transaction, and then to the history.
- **Only one list may open the details.** The history behind the page has the same transaction, so `TransactionList` does so only if the address in the URL is its own.
- **Details are looked up in all loaded rows,** not only in those that the list shows (F11). This also has to work if the history has no rows to show, where `TransactionList` returns nothing today. Which rows the history shows does not change.
- **The back button of Android** needs nothing extra. It closes the dialog on top, and so takes the same way as the arrow.
- **The address is kept as it was saved,** also `M…` and `alice*example.org`, and encoded. So its name is found, and "Send" gets the exact recipient. The app uses a hash router, so none of this reaches a server.
- **Ignored** are an address that is not valid, and the address of the account that is open.

`alice*example.org` is looked up with `lookupFederationRecord` when the page opens, as the history only knows `G…`. If that fails, for example offline, the error shows in place of the list. "Send" still works, as it does its own lookup.

### 4.5 Screen

```
‹  Bob Fischer                         ✎    ⋮
   GAFVCO7N…(all 56 characters)…PS3OL6      ⧉

Your transactions
↙  From Bob Fischer                 15.00 EURMTL
↗  To Bob Fischer                   - 40.00 XLM
        Searched back to Jun 2, 2026
                LOAD MORE

[                   ➤ SEND                   ]
```

It is a full-screen dialog over the account, like "Assets & Balances". So the history keeps its place behind it.

**Header**

- **Title:** the saved name, or the name of another account in this wallet, otherwise the short address. Nothing of the own account is on the page.
- **Address:** always in full. Scammers create addresses that start and end like a known one, and this page is where people decide to send. A tap copies it.
- **Contact icon,** between the title and the menu: person-plus if the address is not saved, a pencil if it is. Both open the editor for contacts that exists today. That one turns into the other also shows that saving worked. It is a normal `IconButton` with a label, as in the header of "Saved Addresses", and is left out for the user's other accounts.
- **Light, like all dialogs.** Gold is the header of the user's own accounts, so the two are not mixed up.

**Button:** only "Send", over the whole width at the bottom. It is disabled for the same reasons as on the account page.

**Menu (⋮)**

- "Hide transactions from this sender", or "Show" if they are hidden. This changes the history, not this page (A3).
- "Inspect" opens the account on stellar.expert.

**List**

- Rows are the same as in the history. Tapping one opens its details.
- The title "Your transactions" stays when there are no rows. `TransactionList` returns nothing in that case today.

| End of the list | Text |
|---|---|
| Loading | Spinner, "Searching… back to Nov 3, 2026" |
| Paused, because of an error | "Searched back to Jun 2, 2026", "Load more" |
| No older history | "That is all since Feb 28, 2026" |
| The same, without a match | "No transactions with this address since Feb 28, 2026" |

The date is that of the oldest loaded transaction. "Since" matters: servers drop old history (F2), so the app cannot say that there was nothing before.

**Accessibility:** all buttons have a label. Only the last two texts in the table are announced (`role="status"`), as a date that changes with every load would be read out each time.

**Strings:** about 10 new ones, in all 7 languages. None has a name in it, so word order is no problem.

### 4.6 Ways to the page

**Addresses in the details of past transactions**

- `TransactionList` provides a context around its details, and `CopyableAddress` opens the page if that context is there. Everywhere else it copies, also while signing (A13, F9).
- This covers every `G…` and `M…` address in the details, such as those of signers. The hash, and issuers that are shown by their domain, are still copied.
- Addresses that open the page have a chevron after them, like other things in the app that open a screen.
- **The icon to save an address** (F12) is left out if that context is there, as the page has it for every address. While reviewing and signing it stays: there a tap only copies, so it is the only way to save a new recipient (A15).

**"Saved Addresses"**

- From the menu, it has its own URL, `/account/1/saved-addresses`. There it gets `onSelect`, and a tap opens the page instead of the editor. The editor is behind the pencil on the page.
- **An address that is not saved:** if the text in the search field is a complete `G…` or `M…` address, a row "Open this address" selects it. The checksum is verified, as a typo would otherwise look like "no transactions". `isPublicKey` does not do that, `StrKey` of the Stellar SDK does.
- "Send" and custom assets open the same dialog with `onSelect`, so they get this row as well. There it fills in the address.

**Fixes that the page needs**

- **The editor opens with an empty name** if it is opened for one address. It has to start with the saved one, or the pencil would lose it.
- **The editor offers "Remove" for an address that is not saved.** The person-plus icon leads there, so it should only show for saved ones.

## 5. Limits

- **"All" is what the servers and the device still have** (F2). The date at the end of the list makes this visible.
- **"Send" does not fill in a memo.** The app asks for one if it knows the recipient as an exchange, as when picking a saved address today. For others, the user has to know.
- **Claimed balances are missing.** A claim does not say who created the balance. So the list shows that Bob offered it, but not that the money arrived.
- **An exchange has one address for many people.** The memos in the rows help to tell them apart.
- **Contacts saved as `M…` or `alice*example.org`:** the page has their name, but rows may show the address, as they do today. For `alice*example.org`, a tap on the address in the details opens the page of the `G…` account, without the name.
- **Copying an address from a past transaction** takes one more tap. So does saving one from a payment.
- **Only the last step back is remembered,** see 4.4.
- **After a reload, closing the page may show the history** instead of the transaction it was opened from. Details only open for transactions that are loaded, and after a reload these are the latest 15 and what the page has searched.
- **"Saved Addresses" opens anew** when the page is closed, so what was typed into its search is gone.
- **Testnet history** is not saved, so A12 does not apply to it.

## 6. Task

One PR, after the one for [the back button of Android](android-back-button.md):

| Part | Files |
|---|---|
| Other sides, amounts, and their unit tests | new file in `src/Account/lib/` |
| Keep `effects` in the rows, return the page loader and all loaded rows | `src/Generic/hooks/_caches.ts`, `stellar-subscriptions.ts`, `useFilteredTransactions.ts` |
| The page | new: `src/Account/components/AddressDialog.tsx` |
| Open the page and "Send" from the URL, close the page to `from`, give "Saved Addresses" an `onSelect` | `src/Account/components/AccountView.tsx` |
| End of the list, which list opens the details and for which rows, context for addresses | `src/Account/components/TransactionList.tsx`, `AccountTransactions.tsx` |
| Tap on an address | `src/Generic/components/PublicKey.tsx` |
| No icon to save an address in past transactions | `src/TransactionReview/components/Operations.tsx` |
| Row for an address that is not saved, fixes of the editor | `src/Assets/components/SavedAddressesDialog.tsx`, `SavedAddressesDetailsDialog.tsx` |
| URLs | `src/App/routes.ts` |
| Strings | `i18n/locales/*/account.json` |
| End-to-end tests | new: `e2e/address-page.spec.ts` |
| Address lookup for these tests: `example.org` with a `stellar.toml` and a federation server that knows `alice`, and answers 404 for any other name | `e2e/fake-services.ts` |

**Unit tests:** each row of the table in 4.1, A4 with a path payment among others and with amounts that cancel out, A5, muxed addresses, a transaction without any other side, and the URLs in 4.4.

**End-to-end tests:**

- From the details of a payment to two addresses, to the page of each (A1, A4)
- While signing, a tap on an address copies it (A13)
- From "Saved Addresses": a contact, a pasted address, a wrong checksum, `alice*example.org`, and a name that the lookup does not find (A2)
- A hidden sender and a tiny payment are in the list (A3)
- 120 transactions with the only match at the very end: it appears without scrolling (A6)
- No match in 700 transactions: goes on to the end, and only then says "no transactions". No older page is requested twice (A6, A7)
- 700 matches: stops once they fill the screen (A6)
- New payments arrive, from this address and from another one, also more than 15 at once (A8)
- "Send" from the page, and back to it with the new payment (A9)
- Save a contact, then edit it: the icon becomes a pencil, the editor has the name, and "Remove" only the second time (A10)
- A payment to an address that is not saved has the icon to save it while signing, and not in the history (A15)
- Closing the details leads to the page (A11)
- Closing the page leads to the transaction it was opened from, and closing that to the history at the same place. The same from "Saved Addresses" (A14)
- The same from a transaction of a hidden sender, which was opened on the page of that sender. Once with other transactions in the history, and once with none (A14)
- The same after details and "Send" were opened and closed on the page, and after a reload (A14)
- Offline after a restart, with more saved transactions than the history loads by itself (A12)
- A failed load is not repeated, then "Load more"

Done when these pass along with `npm run test:unit`, `npm run test:e2e` and `npm run check`. A14 also needs a check with the back button on a phone or an emulator.

## 7. Alternatives

| Option | Verdict |
|---|---|
| **A page for the other account** | **Chosen.** People know it from contact pages, other wallets have it, and it has room for balances later. The history of the own account stays as it is |
| Narrow the history down to one address (revision 2) | Less to build at first sight. But the list needs a second title, a way to close it and special cases for what else is on the account page. There is no place for "Send" and "Save" |
| A link in the details, next to "Inspect" (revision 2) | Cannot work for a payment to several addresses, and there is no room for a third link |
| A magnifier in the history (revision 2) | One more button, while "Saved Addresses" in the menu already has a search |
| Keep copying on tap, and add a button per address | One more icon next to each address. Copying is on the page, where the whole address is visible |
| "Save" or "Edit" as a button next to "Send" (revision 5) | Easier to notice. But it gives something that is done once per contact as much room as the main action |
| The icon to save next to the address, as in payments today | The address fills the width and wraps on phones, and a tap on it copies. There is no icon for editing, and what is edited is the name |
| Saving and editing in the menu (⋮) | More room for the title. But saving takes one more tap, nothing shows that an address is not saved, and it is next to "Hide transactions from this sender" |
| A gold header, as on the account page | Looks like one of the user's own accounts |
| Closing the page always shows the history (revision 3) | People tap an address to check who it is, and then want to go on with the transaction |
| `history.goBack()` to close the page | Closing a screen adds an entry to the history. After details were opened and closed on the page, "back" would open them again |
| Remember the whole way back | The URL grows with every step, for a case that should be rare |
| A hook with a list of its own (revision 1) | Has to merge two lists, remove duplicates and start again when the live one is replaced |
| Pausing after about 250 transactions (revision 2) | Too many taps on "Load more" for addresses that are rarely used, even if the history is saved |
| Search the saved history in the worker | Faster on phones, and the history would not keep the searched rows. But it needs a list of its own. Worth it if larger steps are still too slow |
| An outside index such as stellar.expert | It would learn which addresses the user is interested in, and be one more service to depend on |

## 8. Decisions

Agreed by approving this document:

1. **A tap on an address in a past transaction opens its page.** It no longer copies.
2. **A tap on a contact in the menu's "Saved Addresses" opens its page.** It no longer opens the editor.
3. **Both directions,** not only sent. The issue says "to", but the arrows tell them apart, and "did they pay me back?" is the next question.
4. **The spam filters do not apply.** Who opens the page of one address wants all of it.
5. **The search does not pause** (revision 7). Before, it did after about 250 transactions.
6. **No balances for now.**
7. **Closing the page leads back to where it was opened,** one step.
8. **An icon in the header saves and edits the contact,** and the one next to addresses in past transactions goes away.

## 9. Noticed on the way

Not part of this task:

- "Hide transactions from this sender" in the details also shows for transactions that the user has sent. It then hides all of their own ones, because it takes the source of the transaction. The same entry on the page does not have this problem.
- The links in the details are `#ebbe2c` on almost white. That is a contrast of about 1.7:1, while 4.5:1 is the usual minimum for text.
- `SavedAddressesDetailsDialog.tsx` has a `console.log` left in it.
- The icon to save an address while signing is small, and has no label and no keyboard access (F12).
