---
name: paymentsim
description: "Run billing against paymentsim, haven's Stripe stand-in: checkout, subscriptions, invoices, signed webhooks, the test clock, payment failures and exact metered-usage totals. Use when someone says 'haven payment', 'test billing locally', 'fake Stripe', 'stripe webhook locally', 'advance the billing clock', 'fail a payment', 'replay a Stripe event', 'duplicate webhook', 'usage metering totals', 'paymentsim', 'haven sim payment', or needs to assert on a Stripe call in a test."
user-invocable: true
---

# paymentsim

Fakes exactly the Stripe surface `enterprise/modules/billing` calls, in Stripe's wire shapes
(form bodies, list/search/error envelopes, `Idempotency-Key` replay), and signs webhooks with
`Stripe-Signature: t=<unix>,v1=<hmac>` so billing's real `constructEvent` verifies them. Ids
are counters (`cus_sim000001`); catalog prices keep their real ids. Code: `services/sims/paymentsim`;
spec: `specs/setup/payment-simulator.feature`. State is in memory: a restart forgets it.

## Run it

- Every `haven up` runs it; local and CI stacks need no Stripe account. When `.env` and the shell
  name none of `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE`, the app gets
  `STRIPE_API_BASE=https://payment.<slug>.langwatch.localhost`, `STRIPE_SECRET_KEY=sk_test_paymentsim`,
  `STRIPE_WEBHOOK_SECRET=whsec_paymentsim`. Set your own Stripe test keys in `.env` and those are
  used as they are. `haven up` prints which: `Stripe: paymentsim` or `Stripe: your key from .env`.
- A key kept only in 1Password loses: haven sees no key, injects paymentsim's, and env answers first.
- `haven up -payment` drops the lane (sticky). Restart the API (`haven down` + `up`) after toggling.
- Without haven: `make service svc=paymentsim` with `PAYMENTSIM_ADDR` (default `:5599`),
  `PAYMENTSIM_WEBHOOK_URL`, `PAYMENTSIM_WEBHOOK_SECRET`, `PAYMENTSIM_CATALOG`, `PAYMENTSIM_PUBLIC_URL`.

## Stripe surface

customers create (`address[country]`)/retrieve/del · payment_methods retrieve/detach · prices list (`expand[]=data.product`) · subscriptions
create/retrieve/update/cancel (update and retrieve take `expand[]=latest_invoice`; update takes
`payment_behavior=pending_if_incomplete`: a failed proration charge keeps the items, holds
`pending_update` for 23 h and leaves the invoice open; paying it applies the update once, expiry
voids it) · hosted invoice page at `hosted_invoice_url` (`/invoice/<id>`, a Pay button) · checkout sessions create + `line_items`, retrieve, list (`customer`, `status`, `subscription`) and `expire` · one-off payments (below) · payment_intents and charges retrieve · refunds
create (`payment_intent` or `charge`, optional `amount`; a paid invoice carries `payment_intent`
`pi_<invoice>`, its charge is `ch_<invoice>`) · billing portal
sessions · invoices create (`automatic_tax[enabled]`, `default_payment_method`, `payment_settings[payment_method_types]`)/list/search/retrieve (`expand[]=payment_intent.payment_method`)/finalize/pay (`off_session`, `payment_method`)/create_preview · invoiceitems
create · billing meter_events create, meters list, `event_summaries` (minute-aligned) ·
billing credit_grants create. Anything else answers Stripe's 404 "Unrecognized request URL".

Events fired: `checkout.session.completed|async_payment_succeeded|async_payment_failed`,
`payment_intent.payment_failed`, `customer.subscription.created|updated|deleted`,
`invoice.finalized|paid|payment_succeeded|payment_failed|payment_action_required|voided`, `refund.created`,
`charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.

## Control API (`/_sim/api`) and `haven sim payment`

| Need                          | Call                                                                    | CLI                                                 |
| ----------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------- |
| state                         | `GET status`                                                            | `haven sim payment status`                          |
| seed catalog file             | `POST catalog?mode=test` (stripe-catalog.json body)                     |                                                     |
| seed a (tiered) price/meter   | `POST prices` / `POST meters` (JSON)                                    |                                                     |
| finish a checkout             | `POST checkout/{id}/complete`, or open the session `url`                |                                                     |
| finish as a named buyer       | `POST checkout/{id}/complete {"email","name"}`                          |                                                     |
| settle a delayed payment      | `POST checkout/{id}/settle {"outcome":"succeeded"}`                     | `haven sim payment settle <id> [--fail]`            |
| advance the test clock        | `POST clock/advance {"seconds"}` or `{"to"}`                            | `haven sim payment advance --seconds N`             |
| fail the next charges         | `POST payment-failures {"customer","times","kind"}`                     | `haven sim payment fault --customer cus_…`          |
| retry an open invoice         | `POST invoices/{id}/retry`                                              |                                                     |
| refunds given, with invoice   | `GET refunds`                                                           | `haven sim payment refunds`                         |
| finish as a buyer in X        | `POST checkout/{id}/complete {"email","name","country"}` (default `NL`) |                                                     |
| saved cards, with customer    | `GET payment-methods`                                                   | `haven sim payment cards`                           |
| tax rates by country          | `GET tax`, `POST tax {"country":"NL","percent":21}`                     | `haven sim payment tax [--country NL --percent 21]` |
| refund a charge (any amount)  | `POST charges/{ch_ or pi_}/refund {"amount"}`                           |                                                     |
| raise a dispute               | `POST charges/{id}/dispute {"reason","amount"}`                         |                                                     |
| close a dispute               | `POST disputes/{dp_}/close {"status":"won"}` or `"lost"`                |                                                     |
| disputes raised               | `GET disputes`                                                          |                                                     |
| list events + attempts        | `GET events?type=`                                                      | `haven sim payment list`                            |
| deliver ids in this order     | `POST events/deliver {"ids","signingSecret"}`                           | `haven sim payment deliver --ids a,b`               |
| queue without delivering      | `POST webhooks/hold {"held":true}`                                      | `haven sim payment hold` / `release`                |
| exact metered totals          | `GET usage?customer=&event_name=&from=&to=`                             | `haven sim payment usage --customer …`              |
| forget everything but catalog | `DELETE state`                                                          | `haven sim payment clear`                           |

A licence purchase is a checkout carrying a payment link: create the session with
`payment_link=plink_…` and `customer_email=…` (paymentsim accepts both on create), then complete it
with the buyer's name. `checkout.session.completed` then names the link and carries
`customer_details` {email, name}; billing routes it as a licence purchase only when
`STRIPE_LICENSE_PAYMENT_LINK_ID` equals that link.

A one-off payment (prepaid credits) is a checkout with `mode=payment`, `line_items[n][price_data][currency|unit_amount|product_data][name]`
(or an existing one-time `price`) and `quantity`, plus `success_url`, `customer` or `customer_email`, `metadata`,
`payment_intent_data[metadata]`, `payment_intent_data[setup_future_usage]`, `customer_update[address]`, `automatic_tax[enabled]` and `invoice_creation[enabled]`
(`invoice_creation[invoice_data][metadata]`). Completing it (the page's Pay button or `POST checkout/{id}/complete`)
makes a succeeded payment intent `pi_…` and charge `ch_…`, a paid invoice when asked (listed by `GET /v1/invoices?customer=`,
with `hosted_invoice_url` and `invoice_pdf`), and fires `checkout.session.completed` with `mode` payment, `payment_status` paid,
`payment_intent`, `invoice`, `amount_total`, `currency`, `metadata`. An armed card fault answers `card_declined` and the
session stays open. Refunds through `POST /v1/refunds` or the control API fire `refund.created` then `charge.refunded`
(the invoice-charge refund of a subscription fires `refund.created` only, as before); disputes work on any paid charge.

Tax is added on top (exclusive), by the buyer's or customer's country: NL 21, DE 19, FR 20, BE 21, ES 21, IT 22,
IE 23, GB 20, US 0 percent, any other country 0; `POST tax` changes one (a state reset restores the table). It is the
subtotal times the percent, rounded half up in minor units. A payment checkout with `automatic_tax[enabled]=true` taxes at
completion: `total_details.amount_tax`, `amount_total` = subtotal + tax, `customer_details.address.country`, a payment
intent and charge for the total and an invoice carrying the same `tax`. The buyer's country is the complete call's
`country`, else `NL` (also the hosted page's Pay button, which shows the Tax and Total lines); with `customer_update[address]=auto`
it is stored on the customer (`address.country`). An invoice created with `automatic_tax[enabled]=true` is taxed at
finalize from its customer's address country: none answers 400 `customer_tax_location_invalid` and the invoice stays a draft;
else `tax`, `total_excluding_tax`, `total` and `amount_due` follow and `automatic_tax.status` is `complete`.

Auto top-up. A payment checkout with `payment_intent_data[setup_future_usage]` (and a `customer`) saves a card on completion:
a `pm_sim…` visa 4242 (12/now+3) attached to the customer, named by the intent's `payment_method` and `setup_future_usage`
(`GET /v1/payment_intents/{id}?expand[]=payment_method` inlines it). Without `setup_future_usage` no card is saved and
`payment_method` is null. `POST /v1/invoices/{id}/pay` with `off_session=true` charges `payment_method`, else the invoice's
`default_payment_method`; an unknown card is 404 `resource_missing`, a detached or other customer's one is 400 before any
charge. Armed faults apply: `decline` and `insufficient_funds` answer 402 `card_declined` (`generic_decline` or
`insufficient_funds`); `requires_action` with `off_session=true` answers 402 `authentication_required` (without it,
`invoice_payment_intent_requires_action`). Each failure leaves the invoice open, fires `invoice.payment_failed`
(plus `invoice.payment_action_required` for authentication) and shows on the invoice's intent `pi_<invoice>`:
`requires_payment_method` (declines) or `requires_action`, with `last_payment_error` (carrying the card) and `payment_method`.
`GET /v1/invoices/{id}?expand[]=payment_intent.payment_method` returns the intent inline. The hosted invoice page's Pay
button is the customer's confirmation after an authentication and pays with the same card.

Duplicate = the same id twice in `deliver`; out of order = ids reversed; bad signature =
`signingSecret` other than the configured one. The signature timestamp is the wall clock,
so Stripe's 5-minute tolerance holds after the test clock moves.

## Known gaps (it is not Stripe)

`kind` is `decline` (default), `insufficient_funds`, `requires_action` (the authentication case) or `delayed`; the hosted
page pays with no card form. In a one-off (payment-mode) checkout a card kind leaves the session
open with its payment intent `requires_payment_method` and fires `payment_intent.payment_failed`
(`requires_action` fails 3D Secure); `delayed` (SEPA-like) completes it `unpaid`, intent
`processing`, until `settle`: paid (invoice, then `async_payment_succeeded`) or failed
(`payment_intent.payment_failed`, then `async_payment_failed`). `delayed` waits untaken by invoices
and subscription checkouts. No `payment_intent.created|succeeded` or `charge.*` event is fired for
an attempt, and one charge id stands for every attempt on an intent. A
pending update is only held when the charge is armed to fail, and other parameters of that update
apply at once.

Tax is a flat percent by country: no tax ids, reverse charge, exemptions or per-product tax codes, and a customer has a
country only (no street, city or postcode). Every saved card is the same visa 4242 and it never expires or fails by itself.
Only invoices and payment checkouts take `automatic_tax`; subscription invoices are never taxed.

Proration only for proration_behavior always_invoice (preview and update bill the unused-time credit and charge), other behaviours preview whole periods; no automatic webhook retries; unknown request
parameters are accepted; credit grants are recorded, never applied; invoice items need a
draft `invoice`. Catalog prices without a unit amount are metered on `BILLABLE_EVENTS` and
bill nothing until reseeded with tiers.
