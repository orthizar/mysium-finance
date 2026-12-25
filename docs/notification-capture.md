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
