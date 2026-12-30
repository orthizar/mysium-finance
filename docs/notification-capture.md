# Capturing notification text (development)

To support a new banking or payment app, we first need to see what iOS hands to Shortcuts.
This is a development aid for [#148](https://github.com/orthizar/mysium-finance/issues/148); the app does not use it.

**The captured text is private** (amounts, names, sometimes balances or codes). Keep it on your
devices, never commit it, and replace every real value before quoting it in an issue.

## Build the automation (iOS 27)

Shortcuts cannot share automations, so build it by hand, one per app.

1. Shortcuts → Automation → **+** → the notification trigger → choose the app. No filter at first.
2. Set it to **Run Immediately**.
3. Add **Text**. Insert *Shortcut Input* once on its own line, then once for every property the
   variable offers (tap it to see the list, for example title, subtitle, body, app, date), each on
   a line with its name: `title: <Shortcut Input → Title>`.
4. Add **Append to File**: the Text above, to `mysium-notifications.txt`, with a new line.

For Wallet, do the same with the **Transaction** trigger (card, merchant, amount, name).

Trigger a small real payment, then open the file in the Files app. No server is needed.

## Sending it to your computer instead

On a computer in the same network:

```bash
LOGGER_TOKEN="$(openssl rand -hex 16)"; echo "$LOGGER_TOKEN"
LOGGER_TOKEN="$LOGGER_TOKEN" bun scripts/notification-logger.ts
```

In the automation, replace step 4 with **Get Contents of URL**: `http://<computer>:8787/`, method
POST, header `Authorization: Bearer <token>`, request body *File* = the Text. This is plain HTTP:
use it only on your own network, and stop the logger afterwards.

## What to report

The property names that had content, one line per property with invented values that keep the
wording and number format, the app, the iOS version, and whether it ran while the phone was locked.

## Sending PostFinance, TWINT and Wallet notifications to Mysium Finance

This is the automation the app uses, not the capture aid above. It needs a token that *sends
payments* (Settings). Only the English wordings listed below are read.

1. Shortcuts → Automation → **+** → the notification trigger → PostFinance, TWINT and Wallet (or one
   automation per app) → **Run Immediately**.
2. Add **Get Contents of URL**: `https://<your host>/api/events`, method **POST**, header
   `Authorization: Bearer <token>`, request body **JSON**.
3. Add five fields of type *Text*, each holding one property of *Shortcut Input*:

| Key | Value |
|---|---|
| `source` | App |
| `title` | Title |
| `subtitle` | Subtitle |
| `body` | Body |
| `occurredAt` | Date, with *Date Format* set to **ISO 8601** and **Include ISO 8601 Time** on |

Let Shortcuts build the JSON: it escapes commas, quotes and line breaks, which a line of text joined
with commas cannot. Leave the combined *Notification* property out.

```json
{ "source": "PostFinance", "title": "PostFinance Card Debit", "subtitle": "",
  "body": "CHF 12.30 have been charged to card 1234. Pizzeria Roma 3000 Bern.",
  "occurredAt": "2026-12-23T12:00:00+01:00" }
```

| App | Title | What happens |
|---|---|---|
| PostFinance | PostFinance Card Debit | a card payment |
| PostFinance | Debit booked | joins the card or TWINT payment of up to four days before; else a booking without merchant |
| PostFinance | Credit received | money in; the printed balance is not read |
| PostFinance | Credit card credit | no booking; a lone debit of that amount, up to three days before, counts as a transfer |
| PostFinance | eBill: new invoice | nothing is recorded |
| TWINT | ✅ Payment successful | a payment |
| TWINT | (empty) "… has sent money." | names the credit that arrives within ten minutes |
| Wallet | the card's name | the card payment, one booking with PostFinance's card debit |

Any other message is not stored; Settings shows how many were not understood.

On a shared account both members' phones hear "Debit booked" and "Credit received". Each member
sees their own copy until a statement lists the payment, and one statement line stands for both.

Refunds and reversals are not read. A declined or reversed payment that Wallet announces with an
amount looks like a payment: delete it.

After the first messages, assign *Card 1234*, *Account Current*, *TWINT* and the Wallet card to
accounts in Settings. Use either this Wallet notification or the Wallet **Transaction** automation,
not both: the server cannot tell that the two report the same payment.
