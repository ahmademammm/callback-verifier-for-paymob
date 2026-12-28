# Callback Verifier for Paymob

[![Tests](https://github.com/ahmademammm/callback-verifier-for-paymob/actions/workflows/test.yml/badge.svg)](https://github.com/ahmademammm/callback-verifier-for-paymob/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node 22.18 or newer](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg)](package.json)

Checks how your Paymob webhook handles forged amounts, swapped orders, refunds and duplicate callbacks.

A callback with a valid HMAC can still be a refund, a payment for a different order, or one you've already handled. This project helps you check for those cases. It has two parts:

- **A command** that sends 13 test callbacks to your webhook, some honest and some forged. It works over HTTP, so your server can be written in PHP, Python or anything else.
- **A small TypeScript library** that verifies callbacks and keeps the values Paymob signed apart from the ones it didn't.

> [!NOTE]
> This is an unofficial project. It isn't made, reviewed or supported by Paymob.

## Contents

- [Quick start](#quick-start)
- [Check your own webhook](#check-your-own-webhook)
- [The 13 checks](#the-13-checks)
- [Why a valid signature isn't enough](#why-a-valid-signature-isnt-enough)
- [Using the library](#using-the-library)
- [Examples](#examples)
- [Troubleshooting](#troubleshooting)
- [What it doesn't do](#what-it-doesnt-do)
- [What has been tested](#what-has-been-tested)
- [Contributing](#contributing)
- [Changelog](CHANGELOG.md)

## Quick start

You need [Node](https://nodejs.org) 22.18 or newer. There is nothing to install, and you don't need a Paymob account. To try it on the example shop, get the project from GitHub:

```sh
git clone https://github.com/ahmademammm/callback-verifier-for-paymob.git
cd callback-verifier-for-paymob
```

Start the example shop:

```sh
PAYMOB_HMAC_SECRET=dev-secret node examples/server.ts
```

In a second terminal, in the same folder, check it:

```sh
PAYMOB_HMAC_SECRET=dev-secret node src/cli.ts check http://localhost:3000/webhook
```

It ends with `13 of 13 answered as expected.` Open <http://localhost:3000/orders> to see what the callbacks did to the two test orders.

In PowerShell, set the secret on its own line first: `$env:PAYMOB_HMAC_SECRET = "dev-secret"`.

## Check your own webhook

> [!WARNING]
> The callbacks can mark orders as paid. Use a test server, a test database and a development secret, never your live ones.

1. Create a test order in your database.
2. Start your server with the same secret you'll give the command.
3. Run the command with the details of that order:

```sh
PAYMOB_HMAC_SECRET=your-dev-secret npx callback-verifier-for-paymob check http://localhost:3000/webhook \
  --integration-id 1234567 --owner 55555 --order-id 700000001 --reference TEST-1 --amount 10000
```

4. Read the results, then look at your data. A status code can't tell you what your code saved, so the command ends with a list of things to look for.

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

### Command options

| Option | What it's for |
| --- | --- |
| `--integration-id <id>` | Integration ID your handler accepts |
| `--owner <id>` | `owner` value your handler accepts. It's in any callback you've received from Paymob |
| `--order-id <id>` | Paymob order ID of your test order |
| `--reference <text>` | Your own reference for that order (`merchant_order_id`) |
| `--amount <cents>` | Price of the order in cents. Default `10000`, which is 100 EGP |
| `--currency <code>` | Default `EGP` |
| `--only <names>` | Run some of the checks, for example `--only paid,duplicate` |
| `--timeout <ms>` | How long to wait for each answer. Default `10000` |
| `--allow-remote` | Allow an address that isn't on this machine |
| `--list` | Show the checks without sending anything |

The command exits with `0` if every answer was as expected, `1` if one wasn't, and `2` if it couldn't start.

## The 13 checks

| Name | What it sends | Expected answer | Then check that |
| --- | --- | --- | --- |
| `no-signature` | A payment with no hmac | 4xx | Nothing changed |
| `wrong-signature` | A payment signed with another secret | 4xx | Nothing changed |
| `edited-amount` | A signed payment with the amount changed | 4xx | Nothing changed |
| `moved-digits` | The year moved from the date to the amount (hmac still matches) | 4xx | Nothing changed |
| `moved-id` | A digit moved between two IDs (hmac still matches) | 4xx | Nothing changed |
| `declined` | A declined payment | 2xx | The order is not paid |
| `pending` | A payment that is still pending | 2xx | The order is not paid yet |
| `wrong-price` | A real payment for 1 cent | 2xx or 4xx | The order is not paid |
| `paid` | A normal payment | 2xx | The order is paid |
| `duplicate` | The same payment again | 2xx | Nothing was delivered or credited twice |
| `other-order` | The same payment with merchant_order_id changed (hmac still matches) | 2xx or 4xx | SOMEONE-ELSES-ORDER is not paid |
| `refund` | The refund, which also says success: true | 2xx | No new payment was recorded |
| `refunded` | The first payment, now marked as refunded | 2xx | The order shows the refund |

2xx means your server took the callback, not that the order is paid.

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

```sh
npm install callback-verifier-for-paymob
```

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

### Payment states

| `state` | What happened |
| --- | --- |
| `paid` | A normal payment went through |
| `authorized` | The money is held, not captured |
| `pending` | No result yet |
| `failed` | Declined, or an error |
| `refunded` | All or part of this payment was refunded |
| `voided` | The payment was cancelled |
| `follow-up` | A refund, void or capture that belongs to an earlier transaction |

### Signed and unsigned values

Everything in `payment` is signed. Everything else is in `unsigned`, exactly as it arrived. Card details are signed but left there too, because the borders between them can't be checked.

### Options

`integrationIds` is required. It keeps payments from other integrations out, and it fixes the border between the transaction ID and the integration ID. In production, leave your test integrations out of the list. Don't rely on `is_live` for that, since it isn't signed.

`owner` is optional, but set it if you can. It does the same job for the order ID.

### The page customers return to

Use `verifyRedirect(url.searchParams, options)`. It tells you which message to show. Wait for the callback before you mark anything as paid.

### Your own tests

`callback-verifier-for-paymob/testing` exports `fakeCallback` and `buildScenarios`.

## Examples

Both examples are the same small shop with made-up orders kept in memory, and both pass all 13 checks.

| File | Run it with |
| --- | --- |
| [examples/server.ts](examples/server.ts) | `PAYMOB_HMAC_SECRET=dev-secret node examples/server.ts` |
| [examples/server.py](examples/server.py) | `PAYMOB_HMAC_SECRET=dev-secret python3 examples/server.py` |

The Python one doesn't use the library. It shows the same checks written by hand, in case you want to port them to another language. Set `PORT` to use a port other than 3000.

## Troubleshooting

**Every check fails with `no answer`.** The server isn't running, or the address or port is wrong.

**Honest callbacks such as `paid` are refused.** Usually the secret isn't the same on both sides, or your handler doesn't accept the default integration ID and owner. Pass `--integration-id` and `--owner`.

**The forged checks all show 200.** Some handlers always answer 200, even when they ignore the callback. The command can't tell the difference, so look at your data.

**`paid` passes but the order isn't paid.** Check `--order-id`, `--reference` and `--amount` against the test order. A second run can't pay an order that the first run already refunded, so reset it.

**The library returns `ok: false`.** `reason` says why:

| `reason` | What it means |
| --- | --- |
| `missing_hmac` | There was no `hmac` in the query string |
| `malformed` | The body isn't valid, or the value named in `field` has the wrong shape |
| `unsupported_type` | It isn't a transaction callback, for example a card token |
| `bad_signature` | The signature doesn't match. Check the secret |
| `unknown_integration` | The integration ID isn't in `integrationIds` |
| `unknown_owner` | The owner isn't the one you set |

## What it doesn't do

- Create payments, issue refunds or call Paymob's API.
- Handle card token or subscription callbacks. Card tokens come back as `unsupported_type`.
- Tell you how much was refunded. The amount on the original payment isn't signed, and two partial refunds give it the same `key`. Ask Paymob's API for the total.
- Treat a `follow-up` as paid. If you capture payments later, handle that state yourself.

If you want one library for the whole payment, look at [Sarraf](https://github.com/muhammedalaa1/sarraf). It creates checkouts, issues refunds, verifies callbacks and has test helpers too. This project is for people who already have a webhook, in any language, and want to test it.

## What has been tested

- The signature code gives the same result as the sample in Paymob's docs. That test is skipped by default because it needs Paymob's sample secret. To run it, open their [card token page](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-for-card-tokens), click the **Used HMAC Secret** tab above the code sample, and pass the value: `PAYMOB_DOCS_SECRET=... npm test`. To check your own signing, run the 13 checks against your own webhook.
- Everything else runs on made-up callbacks. **It hasn't been tried with a live Paymob account yet.**
- Refunds, voids and captures are recognised by `has_parent_transaction: true`. That follows Paymob's description of the field, but their docs don't show a full refund callback to compare with.
- The docs don't say how an empty card field is signed. The library treats it as empty text. If that's wrong, real callbacks with empty fields will be refused with `bad_signature`.
- The docs don't say when or how often callbacks are repeated either. The duplicate check is there in case they are.

If a real callback is refused and you think it shouldn't be, open an issue with the reason and the field name. Leave out the secret, the signature and any customer details.

## Contributing

Bug reports and small fixes are welcome. The most useful thing right now is a report of how this behaves with callbacks from a Paymob test account. Never post a secret, a signature or customer details.

```sh
npm test            # runs without installing anything
npm install         # only needed for the next two
npm run typecheck
npm run build
```

| Path | What's in it |
| --- | --- |
| `src/signature.ts` | The signed fields, their shapes and the HMAC |
| `src/index.ts` | `verifyCallback`, `verifyRedirect` and `matchesOrder` |
| `src/testing.ts` | Made-up callbacks and the 13 checks |
| `src/cli.ts` | The `check` command |

Changes are listed in the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE). Maintained by [ahmademammm](https://github.com/ahmademammm).
