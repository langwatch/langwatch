# ADR-201: A PII redaction model call is priced per character and metered like Instant Evals

**Date:** 2026-11-11

**Status:** Accepted

**Revised 2026-11-23:** accepted with the owner's decisions on the Cloud price: the rate is
confirmed, there is no free monthly amount, no minimum per call (assumed, the owner may still set
one), and the free list stays with no end date (decisions 12 to 14).

**Amended 2026-12-09:** a row names the public id `langwatch/pii-redaction-1` and carries the
characters as its input characters (decision 3). Rows written before keep `pii-redaction-model`
and input characters 0, with the characters still in the metadata; no backfill.

**Revised 2026-11-25:** a span of 8,001 to 32,000 characters is split across model calls by the
caller (ADR-207) and stays one priced batch: decisions 2, 6 and 12 say how.

**Revised 2026-12-07:** a split span has no upper length (ADR-207 v7), so spans over 32,000
characters are answered and priced too.

**Revised 2026-11-26:** usage is billed only from the moment the PII redaction price line was
added to the Stripe subscription, never from the month's first day (decision 15).

**Revised 2026-11-26:** euro Growth subscriptions are charged through a euro price on the same
dollar meter, at 0.85 euros per dollar of usage, picked from the Stripe subscription's currency
(decision 11, tasks#1305).

**Revised 2026-11-26:** no organization is priced until an organization admin accepts the price
(decision 15). An organization on Strict without a recorded acceptance, including one that confirmed
the price before this change, keeps rule-based detection (Presidio) at no charge until an
organization admin accepts again; billing counts PII spend only from the later of the price line and
the acceptance (decision 15). The free list is now read when the batch is routed, and an unreadable
one sends the batch to Presidio (decision 7, which recorded nothing and logged the full price
before).

**Revised 2026-11-30:** an annual Growth subscription takes an annual PII redaction price in its
currency, on the same meter at the same unit amount, and both Stripe modes map every price
(decision 11, ADR-174 v24). A pending total older than Stripe's 24-hour identifier window is held
for an operator instead of replayed, so a live replay never charges twice.

**Revised 2026-12-09:** a connected contract's PII redaction usage counts the whole month: it is
still reported only to a subscription carrying the line, but the day the line was added never
narrows its month; the acceptance still does (decisions 12 and 15, ADR-174 decision 26).

**Revised 2026-12-14:** [ADR-250](./250-prepaid-credits-are-spent-first.md) (prepaid credits)
amends three parts of this record. For organisations with `release_strict_credits` on, decision 12:
the meter reports the billable total minus the part prepaid credits paid, never below what it sent;
and routing reads billing's payer as well as the flag and the level. For every organisation, flag
on or off, decision 5: a priced fact is written up to three times, each write abandoned after
500 ms, with waits of 100 and 200 ms between (about 1.8 s at most). The free list
(decisions 7 and 14) still comes first and never draws credits.

**Revised 2026-12-23:** a priced fact none of those writes recorded is then kept in a Postgres
outbox, given 5 s to take it, and a worker sends it again for about 6 hours (ADR-250 decision 10).
It is logged and lost only when the outbox does not take it either. Recording still never fails a
batch, and holds one model call for about 7 s at most, however many spans the call carries.

**Revised 2026-12-26:** PII checks (evaluators, guardrails, `/v1/pii`) have an acceptance and a
monthly maximum of their own, apart from traces (decision 15).

> One line: every strict batch the PII redaction model answers is priced in data-privacy at a
> published rate per character and recorded as a priced fact; gateway writes it to
> `gateway_spend` as request type `pii_redaction`; billing reports the month's dollars on a
> meter of its own, `langwatch_pii_redaction_usd`, once Stripe holds it.

## Context

- The PII redaction model answers strict analysis for organizations on the
  `release_pii_redaction_model_enabled` flag; everyone else, and every failure, stays on
  Presidio (spec `modules/data-privacy/specs/span-pii-redaction.feature`). Each call leaves one
  usage log line. Nothing is billed.
- Two existing ways to charge usage: billable events send a count and Stripe holds the price
  per plan and currency; Instant Evals price each call in code and send a USD total
  (ADR-174). The product chose the Instant Evals way for PII (2026-11-11), with the price
  proposed for the model: 0.00005 dollars per 100 characters. The owner confirmed it on
  2026-11-23: 0.50 dollars per 1M characters.
- Cloud has a payment gate that is not switched on yet; a chosen set of organizations uses the
  model for free (2026-11-06). Self-hosted installs are gated by licence, not by this meter.
- data-privacy cannot depend on `GatewayApi`: gateway depends on trace, and trace on
  data-privacy, so the edge would close a peer cycle.

## Decision

1. **The price is a rate per character, in code.** 500 nano-USD per character sent to the
   model (0.00005 dollars per 100, 0.50 per million), stamped on every record as the rate
   version `pii_redaction@500nano_per_char`. Characters, not tokens: they are what the batch
   cap, the usage line and the price proposal already count. A change of price is a code change
   and a new rate version.
2. **Only an answered batch is priced.** A batch that falls back to Presidio (too long, breaker
   open, timeout, throttle, refusal, routing error) records nothing: the customer pays for the
   model, not for the fallback. A split span (ADR-207) is answered only when every one of its
   calls is; a span with any failed call falls back and is priced for nobody.
3. **data-privacy records a priced fact; gateway writes the ledger row** (ADR-174 decision 13).
   data-privacy appends `lw.data_privacy.pii_redaction_spend_priced` on the organization's
   aggregate. Gateway's peer subscriber writes one confirmed `gateway_spend` row, request type
   `pii_redaction`, model `langwatch/pii-redaction-1`, no virtual key, input tokens zero, input
   characters the characters priced, cost the customer price, our estimated cost and the
   characters in the metadata. Gateway looks up the
   team itself, as for the judge.
4. **The request id is derived from the record and the batch.** A hash of the project, the
   record's own key and the texts sent. A span's key is its trace and span ids; a log record's
   is the time it is stored under (event time, else observed time, else the time it was
   accepted); a metric point's is its metric name, start time and time. A retried ingestion
   gives the same id and the ledger, keyed by project and request id, keeps one row. The same
   text in another record is another call and is charged again: an SDK re-exports a metric's
   attribute set every interval, and a service logs the same line many times. A log record with
   no time carries the time it was accepted, so a retry of it is charged again, as it is also
   stored again.
   The hash is an HMAC under a key derived from the deployment's key pepper (API_KEY_PEPPER,
   else CREDENTIALS_SECRET, else NEXTAUTH_SECRET, as api-key's chain), never a plain hash: the
   id is stored in `gateway_spend` and served back, and a plain hash of a short text such as a
   phone number could be confirmed by hashing guesses. A deployment that names the model and has
   no pepper refuses to boot; one that names no model prices no call and needs none.
5. **Recording never blocks redaction.** A fact that cannot be dispatched is logged at error
   with its amounts and the redacted batch is returned (revised 2026-12-14 and 2026-12-23: a priced
   one is retried and kept in an outbox first, within a bound). Under-billing a call is preferred to
   failing a customer's ingestion.
6. **Our cost is an estimate from the call's duration.** Lambda's arm64 rate for 7 GB times the
   measured duration, plus the per-request fee. It ignores the warmer and HTTP deployments
   cost nothing here. It is for margin reports only and is never billed. A split span's cost is
   the sum over its calls: each call's duration at 7 GB plus one request fee per call, so the
   overlap and the extra request fees show in our cost, never in the price.
7. **A free list records at price zero.** Organizations on `release_pii_redaction_model_free` get a
   priced fact with a price of zero and the cost kept. The release flag still says who may use
   the model; the free list says who pays nothing. Routing reads the free list once a minute per
   organization and hands the recorder whether the call is priced; the recorder reads no flag, so
   a change to the list during a call never prices that call. A free list that cannot be read
   sends the batch to Presidio as `routing_error`, priced for nobody: a recorded fact fixes its
   request id's price for good, so a guessed zero would stay, and a guessed full price could charge
   a free org. An organization admin's acceptance of the price ends the list's effect while the
   flag stays on: from then its calls are priced, unless staff keep the organization free
   (`setPiiModelKeptFree`, the data-privacy README's Financing).
8. **The spend is outside gateway budgets.** The debits process skips `pii_redaction`
   outcomes, so a spent AI budget never turns redaction off.
9. **A meter of its own, reported only once Stripe holds it.** `langwatch_pii_redaction_usd`,
   in the Instant Evals units (1/10,000 dollar, truncated), its own checkpoint, the same
   usage-billed rule (ADR-174 decision 12). Until the catalog maps the meter in a mode, nothing
   is reported and the checkpoint stays; the first report after carries the month from zero.
   Creating the meter and its price in Stripe is what starts charging.
10. **Reported only to a subscription that prices it.** Stripe accepts a meter event that no
    subscription line prices and bills it at nothing, so a report would advance the checkpoint
    and lose the charge. The PII meter first lists the customer's subscriptions at Stripe and
    reports only when an active, past-due or trialing one has a line on
    `GROWTH_PII_REDACTION_USD` or `GROWTH_PII_REDACTION_EUR`, by price id, lookup key or
    `langwatch_key` metadata, in one subscriptions read. The check
    is shared with Instant Evals and behaves as ADR-174 decision 18 says: a held month sends
    nothing, writes no total and warns with the amount held; a failed read counts toward the
    circuit breaker; a pending total is replayed. The other meters do not wait on it.
11. **Checkout adds the price in the subscription's currency (revised 2026-11-26).** A Growth
    checkout in dollars carries the metered `GROWTH_PII_REDACTION_USD` line, like Instant Evals,
    wherever the mode maps it: $1.00 per dollar of redaction usage, monthly. A checkout in euros carries `GROWTH_PII_REDACTION_EUR` on the
    same dollar meter at 85 euro cents per dollar of redaction usage: the dollar price's unit
    amount times 0.85, the seat ratio of EUR 29 to USD 34. The currency is
    the one Stripe holds the customer in, never `Organization.currency`, which can disagree.
    An annual checkout carries `GROWTH_PII_REDACTION_USD_ANNUAL` or
    `GROWTH_PII_REDACTION_EUR_ANNUAL` instead, on the same meter at the same unit amount, since
    Checkout refuses a monthly line on an annual plan (ADR-174 v24). Both modes map every one of
    these ids. The settings page quotes Strict at
    0.425 euros per 1M characters to an organization billed in euros. A Growth plan type names its
    currency (`GROWTH_SEAT_EUR_*`); for any other paid plan (legacy, Enterprise, set in Ops) the
    page asks billing, which reads the currency Stripe holds the customer in. That is display
    only; the charge follows the Stripe subscription. The page quotes dollars when the reader may
    not read the plan, the plan is free, or no Stripe currency is fixed. It quotes no price at all
    until the plan and that currency answer; a refresh that fails keeps the last answer. A rule saved at Strict meanwhile waits, reading the plan again, then asks.
12. **No free monthly amount (revised 2026-12-14).** Every character the model is sent is priced
    from the first one of the month, or of its price line when that was added later on a Cloud
    subscription (decision 15; a connected contract keeps the whole month); the meter reports
    that whole total, nothing taken off. A free organisation on Cloud, which the meter never
    bills, runs only its first $1.00 of priced spend on the model, then the basic check
    ([data-privacy ADR 002](../../../modules/data-privacy/adrs/002-strict-free-allowance.md)). The characters
    are counted as sent, after the in-process standard detection has masked what it finds (a
    phone number is counted as its marker), so the customer pays for the text the model read. The
    length cap (8,000 characters for one call, a longer span being split, ADR-207) is measured on
    that masked text too, and a split span is priced on its texts' characters once, as if sent in
    one call: the 200-character overlap between pieces is never billed.
13. **No minimum per call.** A batch is priced at its characters times the rate and never raised
    to a floor: a 50-character span is 25,000 nano-USD. This is assumed, not yet decided for good;
    a minimum would be a code change in data-privacy and a new rate version.
14. **The free list has no end date.** Organizations on `release_pii_redaction_model_free` stay
    free for as long as LangWatch keeps them on it, or until one of their admins accepts the price
    (decision 7). Ending it for the others is an operator change to the flag, not a deploy; calls
    recorded while it was on stay at zero. Once
    `release_pii_checks_need_payer` is on (off by default) it covers traces only: evaluators,
    guardrails and `/v1/pii` then need a payer (ADR-213 decision 2).
15. **Usage is billed only from the moment the price line was added and an organization admin
    accepted the price (revised 2026-11-26).** All charges start from the day the line is added to
    the subscription (Sergio, 2026-11-26). The month the meter reports starts at the latest of the
    month's start, the growth-seat subscription's start, the creation of the
    `GROWTH_PII_REDACTION_USD` line, read off the same subscriptions list decision 10 already makes,
    and the organization's acceptance below. The first report after the line is added carries only
    usage since then, never the month from its first day, and a month the line narrows never reports
    below what it already sent. Usage while no line existed on any subscription is never billed, and
    a line with no creation time is refused as a failed read. The rule, its replacement handling and
    its trade-offs are ADR-174 decision 26, shared by both usage meters.

    **A connected contract keeps the whole month (revised 2026-12-09).** A self-hosted install on a
    sales contract is still reported only to a subscription carrying the line (decision 10), but
    the line's creation never narrows its month, as before the line date: its month starts at the
    later of the month's start and the acceptance below.

    **Only an organization whose admin accepted the price is priced.** On Cloud, a Strict batch of
    an organization with the flag reaches the model when the organization is on the free list
    and never accepted (unpriced) or an organization admin accepted the price (priced); otherwise it stays on Presidio,
    counted and logged as `not_accepted`, and nothing is recorded: an organization on Strict without
    a recorded acceptance, including one that confirmed the price before this change, keeps
    rule-based detection (Presidio) at no charge until an organization admin accepts again. The
    acceptance is the organization's own record (`Organization.piiRedactionModelAcceptedAt` and
    `piiRedactionModelAcceptedByUserId`, as Instant Evals' consent), written by data-privacy's
    `acceptPiiRedactionModel` under `organization:manage` through `OrganizationApi`; the first
    acceptance is kept and the product never withdraws it. The settings page records it when an
    admin confirms the price: picking Strict, switching a rule-based Strict to the model (offered
    wherever the page shows Strict, a team or project rule under an organization on Essential
    included), or saving a Strict rule. Routing reads it once a minute per organization, so an
    acceptance reaches the model within a minute. Billing counts an organization's PII spend only
    from the moment of the acceptance: none without one, none in a month that ended before it. The
    spend read answers the moment it read from, so a month the acceptance narrows never reports
    below what it already sent, as one the line narrows. A pending meter total (a send cut off
    before Stripe confirmed it) is replayed under its own identifier by the next report, without
    waiting for the price or the spend read, and kept as reported, even above the spend from the
    acceptance on. The replay is not bounded in time: that limit is the shared meter reporter's, as
    the trade-offs state. Self-hosted is unchanged: the licence decides and no call is priced.

    **PII checks have an acceptance and a maximum of their own (revised 2026-12-27).** The price can
    be accepted for checks alone (`Organization.piiChecksPriceAcceptedAt` and
    `piiChecksPriceAcceptedByUserId`), through `DataPrivacyApi.acceptPiiChecksPrice`, which takes an
    admin's user id and refuses an API key.
    The acceptance above covers checks too, from its own date. Billing counts from the first of
    the two: before the organization-wide one only checks are priced, so traces add nothing. On
    Cloud an organization's checks share one maximum per UTC month at list price, 100 USD unless
    staff set another, whoever pays. At it every check pauses until the next month and none is
    charged; a guardrail is skipped and its text passes, marked as not checked. Traces neither
    count nor pause. Use is summed about once a minute, so checks overshoot a little, and a use
    that cannot be read pauses nothing. A process that dies loses at most its last minute of
    counts: those checks are billed but not counted towards the maximum. Admins (through nurturing)
    and operators hear once at 80 percent and once at the maximum, and again once the organization
    starts to pay or its maximum changes. A second acceptance repeats nothing.
    Staff can keep an organization's checks free up to an amount; an acceptance ends that. Staff can
    also charge checks for an organization that agreed with LangWatch outside the product, with
    `privacy.set_pii_check_terms` (ADR-202). That stores the date and no user, so billing counts
    from it as from an acceptance and never earlier. It is refused on the free plan and when neither
    the bill nor credits can be charged. Staff can take it away until an admin accepts either price:
    what the meter already sent stays billed, a report under way may still arrive with use from
    before, and nothing after that is billed. Prepaid credits are different: the balance is worked
    out on every read and counts PII only from the stored date, so the credits used since the charge
    come back when staff take it away. Charged again in the same month, new use is billed
    once it passes what was already sent. For an organization on the free list the cost of free
    checks counts towards the monthly cap on what LangWatch pays, which its traces share. A late trace refused at the maximum is not sent again. Self-hosted has
    neither price nor maximum. Spec:
    `modules/data-privacy/specs/pii-checks-monthly-maximum.feature`.

## Rationale / Trade-offs

Pricing in code (Instant Evals) over a count priced in Stripe (billable events) was the
product's call: it reuses the ledger, the spend page and the monthly report as they are. The
cost is a price set in dollars and a deploy for every price change.

Euro customers pay through a second price on the same meter at a fixed 0.85 euros per dollar
(decision 11). A fixed ratio keeps an invoice the same every month, as seats are; the cost is
that euro and dollar customers drift apart in real terms as the exchange rate moves, until a
re-price, and a live rate was rejected because the invoice would change month to month. One
meter keeps usage in one place with one checkpoint, so a currency never splits or double counts
it; the cost is a meter named in dollars that invoices euros. A separate euro meter was rejected
as two meters to keep in step. The price sync refuses a euro price that drifts from the ratio.

A meter of its own keeps the invoice line honest and lets charging start independently of
Instant Evals.

No free monthly amount (decision 12) keeps the price one number a customer can check against
the ledger, and keeps a free tier from being farmed by many small organizations. The cost: no
customer can try the model at no charge without being put on the free list by hand, and the
meter's units (1/10,000 dollar, truncated) leave up to a hundredth of a cent of each month unbilled.

No minimum per call (decision 13) makes a short span cheap, which suits chat traces of many
small turns. The cost: every call carries a fixed part of our cost, the request fee and the
model's time per call whatever its length, so a call of a few characters is priced under what it
costs us. At 7 GB each 100 ms of a call costs about 9,300 nano-USD, the price of 19 characters.
The usage line and the cost kept on every row (decision 6) show how often that happens.

A free list with no end date (decision 14) keeps the promise made to the organizations that
used the model before it was priced. The cost is our model spend with no revenue for as long as
they stay; every free row keeps our cost in its metadata, so a margin report sees it.

Spans over 8,000 characters, which fell back for free before ADR-207, are answered and priced
at the same rate per character: the customer on Strict pays for the model on them.

The model's routing reads the flag and the level, never the subscription. A Strict project of an
organization with the flag is priced whatever its plan, and the meter holds the usage until the
subscription carries the price (decision 10). What stops a customer who does not want to pay is the
acceptance (decision 15): the settings page asks an admin before it turns Strict on at a price and
keeps the level it had when it is cancelled; Essential never reaches the model or Presidio. An
organization, team or project on Strict without a recorded acceptance, including one that confirmed
the price before this change, keeps rule-based detection (Presidio) at no charge until an
organization admin accepts again, and the page shows it rule-based. The switch to the model sits on
the organization card only, because one acceptance covers every Strict rule in the organization, and
shows there whenever the page shows a Strict rule, the organization on Essential included; a team or
project rule on Strict moves once an organization admin accepts there. The cost: such an
organization keeps the rule-based detection until an admin acts, and nothing but the page tells it
(the owner, 2026-11-26: no prompt, no email). A team or project admin cannot accept for the
organization, so a Strict rule they save waits on an organization admin.

Billing reads the acceptance from `Organization` through its own repository rather than asking
`OrganizationApi`: organization depends on billing, so the reverse edge would close a peer cycle,
and billing is already a named reader of the table. The read is separate from billing's cached
organization lookup, so that cache's shape and key stay as they are.

A pending PII total above the spend the acceptance covers is replayed and kept, never dropped. Only
the replay under its own identifier tells whether Stripe already took the cut-off send: Stripe
answers a repeat it holds as already existing, and counts one it never got, so dropping it
double-counts a send Stripe took. The cost: PII spend from before the acceptance that was already
reported, by a release before this rule or in a pending send, is never corrected down; the floor
keeps it as it keeps what a line's later start would take back (ADR-174 decision 26). It is accepted
in live too: no release before this rule reported a live PII total, the price-line rule means nothing
is reported before a line exists, and what is left is at most one cut-off send, counted once.

The shared meter reporter, the same for the events, Instant Evals and PII meters, bounds a replay by
age (revised 2026-11-30, before the meters were mapped live). Stripe keeps an identifier for 24
hours, so a pending total first written more than 23 hours ago (`pendingSince` on the checkpoint),
or one with no recorded start, is not replayed: it holds the month with an alarm for an operator.
The meter's summary cannot settle it instead, since it sums every send in a window: another month's
send, an earlier send in the same minute or a negative correction can match or cancel this one. A
held total may or may not have reached Stripe, so its charge is unknown until an operator settles
it, but it is never charged twice
(`stale-pending-replay.rules.ts`). The floor retired two other limits for this meter: a month the line or the acceptance
narrows sends no negative PII delta, so none lands on an invoice Stripe already finalised, and no
delta's identifier repeats.

## Consequences

- Rows land on `gateway_spend` from the first deploy; the monthly report sends nothing until
  the meter is in the catalog.
- A subscription bought before the price existed holds its PII spend until the line is added
  to it. Usage stays on the ledger, so nothing is lost while it waits.
- The report makes one Stripe subscriptions read per organization with PII spend each time
  it runs.
- A spend page lists `pii_redaction` rows beside gateway and Instant Evals spend.
- Settled 2026-11-23: no free monthly amount, no minimum per call (assumed) and a free list
  with no end date. Still open: whether a minimum per call is wanted after all.

## References

- Related ADRs: [ADR-174](./174-instant-evals-judge-call-is-metered.md), [ADR-250](./250-prepaid-credits-are-spent-first.md),
  [ADR-190](./190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md).
- Spec: `modules/data-privacy/specs/pii-redaction-billing.feature`.
