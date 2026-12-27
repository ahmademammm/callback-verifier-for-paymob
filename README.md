# Callback Verifier for Paymob

Checks how your Paymob webhook handles forged amounts, swapped orders, refunds and duplicate callbacks.

A callback with a valid HMAC can still be a refund, a payment for a different order, or one you've already handled. This project helps you check for those cases. It has two parts:

- **A command** that sends 13 test callbacks to your webhook, some honest and some forged. It works over HTTP, so your server can be written in PHP, Python or anything else.
- **A small TypeScript library** that verifies callbacks and keeps the values Paymob signed apart from the ones it didn't.

It has no runtime dependencies. This is an unofficial project and isn't connected to Paymob.

It isn't on npm yet. To use it, download this repository and run the commands from its folder. You need Node 22.18 or newer.

## Try it on your webhook

Start your server with a test database, then:

```sh
PAYMOB_HMAC_SECRET=your-dev-secret node src/cli.ts check http://localhost:3000/webhook \
  --integration-id 1234567 --owner 55555 --order-id 700000001 --reference TEST-1 --amount 10000
```

The order ID, reference and amount should belong to a test order in your database. You'll find `owner` in any callback you've received from Paymob.

This is part of the output from a small Python test server that checks the HMAC and nothing else:

```
ok   edited-amount    401
FAIL moved-digits     200
     sent the year moved from the date to the amount (hmac still matches)
     expected a 4xx answer
FAIL moved-id         200
     sent a digit moved between two IDs (hmac still matches)
     expected a 4xx answer
```

A status code can't tell you what your code saved, so the command ends with a short list of things to look at in your database. To go through them one at a time, use `--only paid,duplicate`. `--list` shows every check.

The command only talks to your own machine unless you add `--allow-remote`. The callbacks it sends can mark orders as paid, so point it at a test server.

If your webhook always answers 200, even to forged callbacks, the forged checks will show as failed. Look at your data in that case.

## Why a valid signature isn't enough

Paymob [documents](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback) the signature as 20 values joined together and hashed. A few things follow from that.

**Most of the callback isn't signed.** `merchant_order_id`, `is_live`, `is_refund` and `refunded_amount_cents` are not among the 20. If you find the order by `merchant_order_id`, someone holding one valid callback can change that field and the signature will still match. Use Paymob's own order ID, which is signed.

**The values are joined with nothing in between.** These two sign the same text:

```
amount_cents 10000      created_at 2026-01-05T12:30:00
amount_cents 100002026  created_at -01-05T12:30:00
```

The second date isn't valid, but a handler that never checks the date won't notice. Comparing the amount with the exact order price stops most of this. The library also checks the shape of each value.

**Customers get signed values too.** The redirect back to your site carries the same 20 values and a signature made with the same formula and secret. So a valid signature doesn't prove that a request came from Paymob's servers.

**A refund says `success: true`.** Refunds are transactions of their own. The original payment is also sent again with the same ID and `is_refunded` switched on. If you mark every successful callback as paid, a refund looks like a sale. If you skip every ID you've seen before, you miss the refund.

## Using the library

```ts
import { matchesOrder, verifyCallback } from 'callback-verifier-for-paymob';

const result = verifyCallback(
  { body: rawBody, hmac: url.searchParams.get('hmac') },
  { secret: process.env.PAYMOB_HMAC_SECRET!, integrationIds: [1234567], owner: 55555 },
);

if (!result.ok) return new Response(result.reason, { status: 400 });

const { payment, state, key } = result;
// 1. Save `key` under a unique constraint. If it's already there, stop.
// 2. Find your order by payment.orderId.
// 3. If state is 'paid' and matchesOrder(payment, order), mark it as paid.
// Do all three in one database transaction.
```

There is a complete server in [examples/server.ts](examples/server.ts).

| `state` | What happened |
| --- | --- |
| `paid` | A normal payment went through |
| `authorized` | The money is held, not captured |
| `pending` | No result yet |
| `failed` | Declined, or an error |
| `refunded` | All or part of this payment was refunded |
| `voided` | The payment was cancelled |
| `follow-up` | A refund, void or capture that belongs to an earlier transaction |

Everything in `payment` is signed. Everything else is in `unsigned`, exactly as it arrived. Card details are signed but left there too, because the borders between them can't be checked.

`integrationIds` is required. It keeps payments from other integrations out, and it fixes the border between the transaction ID and the integration ID. In production, leave your test integrations out of the list. Don't rely on `is_live` for that, since it isn't signed.

`owner` is optional, but set it if you can. It does the same job for the order ID.

For the page customers return to, use `verifyRedirect(url.searchParams, options)`. It tells you which message to show. Wait for the callback before you mark anything as paid.

For your own tests, `callback-verifier-for-paymob/testing` exports `fakeCallback` and `buildScenarios`.

## What it doesn't do

- Create payments, issue refunds or call Paymob's API.
- Handle card token or subscription callbacks. Card tokens come back as `unsupported_type`.
- Tell you how much was refunded. The amount on the original payment isn't signed, and two partial refunds give it the same `key`. Ask Paymob's API for the total.
- Treat a `follow-up` as paid. If you capture payments later, handle that state yourself.

If you want one library for the whole payment, look at [Sarraf](https://github.com/muhammedalaa1/sarraf). It creates checkouts, issues refunds, verifies callbacks and has test helpers too. This project is for people who already have a webhook, in any language, and want to test it.

## What has been tested

- The signature code gives the same result as the sample in Paymob's docs. The test needs the sample secret, which their [card token page](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-for-card-tokens) shows under "Used HMAC Secret". Pass it as `PAYMOB_DOCS_SECRET`; without it, that one test is skipped.
- Everything else runs on made-up callbacks. **It hasn't been tried with a live Paymob account yet.**
- Refunds, voids and captures are recognised by `has_parent_transaction: true`. That follows Paymob's description of the field, but their docs don't show a full refund callback to compare with.
- The docs don't say how an empty card field is signed. The library treats it as empty text. If that's wrong, real callbacks with empty fields will be refused with `bad_signature`.
- The docs don't say when or how often callbacks are repeated either. The duplicate check is there in case they are.

If a real callback is refused and you think it shouldn't be, open an issue with the reason and the field name. Leave out the secret, the signature and any customer details.

## Working on it

```sh
npm install
npm test
npm run typecheck
npm run build
```

The tests run without `npm install`. Only the type check and the build need it.

## License

MIT. Maintained by [ahmademammm](https://github.com/ahmademammm).
