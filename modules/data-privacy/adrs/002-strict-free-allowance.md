# Strict's first $1.00 free for a free organisation on Cloud

**Status:** Accepted

**Behavioural contract:** [Strict free allowance](../specs/pii-strict-free-allowance.feature)

## Context

On LangWatch Cloud an organisation admin can accept the Strict price (ADR-201 decision 15) on
any plan. Its traces and its gateway `/v1/pii/*` calls then run on the paid PII Redaction Model,
but billing's monthly report charges only usage-billed organisations, so a free organisation
runs the model for nothing. We want a free organisation to try Strict, then stop.

This revises [ADR-201](../../../dev/docs/adr/201-pii-redaction-model-call-is-metered.md)
decision 12 (no free amount) for free organisations on Cloud only, as the owner decided on
2026-12-14 (ADR-201 decision 12 carries the revision line): a paying organisation is still priced
from its first character. It copies Instant Evals (ADR-174 decisions 8 and 12): $1.00 per
organisation for its whole life, no limit per person, and the call that crosses it goes through.

## Decision

1. **Allowance.** A free organisation gets its first $1.00 of priced Strict spend
   (`PII_STRICT_FREE_ALLOWANCE_NANO_USD`, about 2M characters). Counted spend is every priced call
   of the organisation's whole life, including calls made before this shipped and calls made
   while it was on a paying plan. An unpriced (free-listed) call never counts. So a Growth
   organisation that drops to Free is usually already past $1.00 and goes straight to the basic
   check. That is intended.
2. **Who is free.** One rule, `piiStrictFreeAllowanceOf` in
   `process/src/rules/pii-strict-free-allowance.rules.ts`, reads billing's usage-billed fact:
   usage billed pays on the monthly bill; on a paying plan the meter does not bill (the old
   tiered plans) is uncapped and sees nothing, as today; anything else, and an organisation
   billing never told us about, is free. We use the fact, not `EntitlementApi` `plan.free`: a
   payment-failed Growth organisation still counts as billed.
3. **Two folds of our own.** data-privacy keeps a copy of billing's usage-billed fact
   (`PiiRedactionUsageBilling`, newest stamp wins, a real fact wins a tie, as the Instant Evals
   judge folds it, ADR-174 decision 17) and a Postgres state projection on its own spend
   pipeline summing `priceNanoUsd` per organisation (`PiiRedactionSpendTotal`). It calls no
   gateway or billing `*Api`. Billing's fact gains an optional `paidPlan` (an active, non-free
   subscription), so tiered organisations are told apart with no new peer. Delivery is
   at-least-once and a retried call can restage the same request, so the total keeps the last
   1000 request ids it added and skips a repeat; it drops them once the total reaches $1.00,
   where a repeat can no longer change the answer.
4. **History.** The spend events are on the `pii_redaction_spend` aggregate, which
   `event-log-retention-policy.ts` classes `indefinite`, so their `event_log` rows never expire.
   That class landed in the same commit as the pipeline (#9505), so every priced call since the
   first is in the log, and a projection replay from the start of the log rebuilds every total.
5. **Routing.** With the flag on, a free organisation that accepted runs the model until its
   spend reaches $1.00, then Presidio with the fallback reason `free_allowance_used`. A failed
   read is `routing_error`, so the batch stays off the model. Paying, tiered, free-listed and
   self-hosted organisations are unchanged. Only `uncapped` and `allowance_used` answers are cached
   for 60 seconds; allowance left is read again for every batch, so the batch after the one that
   crosses $1.00 is capped.
6. **Gateway door.** `/v1/pii/detect` and `/v1/pii/redact` refuse a free organisation past its
   allowance with `pii_free_allowance_used`, HTTP 402, before the model runs. A failed read
   fails the call, unpriced.
7. **Settings page.** The settings snapshot carries the allowance only where it applies. The
   Upgrade to Growth link is written inline (`/settings/subscription?checkout=growth`), so the
   billing browser package is untouched. The Usage page is out of scope: billing owns it.

## Rollout

Behind the per-organisation flag `release_pii_strict_free_allowance`; off is today's behaviour.
Turn it on only after both background steps ran, or a paying organisation with no folded fact
reads as free:

- `billing:record-usage-billing-catch-up-for-pii` re-sends every organisation's usage-billed
  fact (the first catch-up ran before data-privacy folded it, and nothing replays history).
- `data-privacy:replay-pii-redaction-spend-totals` rebuilds each spend total from the log.

## Trade-offs

- **Overshoot (accepted by the owner, 2026-12-14, as Instant Evals does).** The total grows only
  once a call is recorded and folded, so calls in flight together each pass, and the one that
  crosses $1.00 runs in full. Gateway: one call is at most 8,000 characters ($0.004) and must fit
  in what is left, so the overshoot is $0.004 per call in flight. Traces: a batch is not priced
  before it runs and a split span has no upper length, so the crossing batch can run up to the span
  limit (8 MiB, about $4.19), plus every batch in flight with it. Never billed: billing does not
  charge free organisations. An atomic reservation per organisation is the fix if it is abused.
- **Allowance reads.** The gateway door reads the allowance on every call, and routing on every
  batch of a free organisation with allowance left (a flag and two primary key reads), uncached,
  so neither answers past $1.00 from a stale minute. A cache is the fix if those reads ever show
  up in latency.
- **Tiered organisations.** Open question for the owner: uncapped and unbilled (today's
  behaviour, the default here) or capped. Flipping it is one line in the rule.
- **New organisations (accepted by the owner, 2026-12-14, as Instant Evals does).** The allowance
  is per organisation, so one person can create organisations to get another $1.00 each. Sign-up
  already has its human check and throwaway-domain list; a per-user or per-domain limit is the fix
  if it is farmed.
- **Credits (ADR-250, #10585, merged).** Billing's `payerOf` and this cap gate the same two places.
  This was to become one step of `payerOf`, free $1.00 first; as merged, credits are spent first
  and this cap is asked only when the payer is `none`, so credit-paid spend also counts towards
  the $1.00. Which comes first is an open question for the owner.
- **Payer rules on PII checks (main).** A financed organisation (ADR-250, the free list) is
  routed before the allowance and never capped by it. On `/v1/pii/*` the monthly maximum and,
  with `release_pii_checks_need_payer` on, the need for a chargeable payer are asked first: a
  free organisation with no bill or credits then gets `pii_checks_not_paid` with allowance
  left. Both flags are off by default; whether the allowance should count as a payer is an open
  question for the owner.
- **Copied rule.** `usageBillingFactWins` is copied from the judge, not shared; moving it to
  billing's contract is a follow-up.
