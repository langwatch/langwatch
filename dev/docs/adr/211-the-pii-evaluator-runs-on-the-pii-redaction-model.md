# ADR-211: The PII evaluator and guardrail run only on the PII model, for paid organizations

**Date:** 2026-12-02

**Status:** Accepted

> One line: the LangWatch PII model is the only detector behind Strict trace redaction and the PII
> evaluator and guardrail. A check runs through data-privacy's `evaluatePiiOnModel`, billed per
> character for paid organizations; organizations without a paid plan get an upgrade error. A
> redaction step the model cannot answer fails and is retried, never answered by anything else.

## Context

- Strict trace redaction runs on the PII model and is priced per character (ADR-201). The PII
  evaluator and guardrail ran a rule-based detector in langevals, so a check could miss what
  Strict redaction catches on the same text.
- The levels below Strict (Essential, and the native part of a custom level) run in process in
  TypeScript (the native floor), with no external call.
- The model answers one exchange: route `/presidio/pii_detection/evaluate` (a wire path), body `{ data: [{ input }], settings: { entities,
min_threshold } }`, and a result with the findings and the anonymized text.
- The model's routing, breaker, split slots (ADR-207), usage log and spend recording live in
  data-privacy. Evaluation may only reach data-privacy through its `*Api`.

## Decision

1. **Two `DataPrivacyApi` operations.** `evaluatePiiOnModel` takes one text, the entities, the
   threshold, an optional request key and the caller's signal. It answers `answered` with the
   findings and the masked text, or `failed` with a reason, and throws `PiiModelPlanRequiredError`
   (`pii_model_plan_required`, 402) for an organization without a plan.
   `getPiiEvaluationAccess` tells the evaluator picker the same routing without a call.
2. **Routing is by plan only.** On Cloud, an organization whose active plan is not free is routed
   and priced. Self-hosted, the Enterprise licence routes it unpriced, as for Strict redaction.
   The model flag, the free list and the price acceptance are not read for a check: they gate the
   trace redaction rollout, and a check has no other detector to go to.
3. **No other detector.** No model on the deployment, the breaker open, a timeout (the model's, or
   the caller's deadline), a throttle, a refusal, an answer without a list of findings or a full
   split queue all answer `failed`. Evaluation turns it into an error result
   (`error_type: pii_model_<reason>`), so a guardrail follows its on-error policy. Nothing is
   billed for a failed check.
4. **Long texts are split, up to 1,000,000 characters.** A check over 1,000,000 characters is
   refused with `PiiTextTooLongError` (`pii_text_too_long`, 413, the customer's fault). Up to
   8,000 characters is one call under the single-call breaker. Longer texts are cut by ADR-207's rules (4,000-character pieces,
   200-character overlaps) into as many calls as they need, run on the split slots under the split
   breaker. A call waits in the slot queue while every slot is taken, until the caller's deadline
   (the guardrail's deadline, the evaluation's signal) or at most 5 minutes, the evaluator's
   timeout; then the check fails as `timeout`. A deadline the caller set says nothing about the
   model, so it neither opens nor closes a breaker. Every character is billed. The pieces' findings are shifted
   into the text's offsets and merged where the overlap repeats them. A check only counts what was
   found and stores nothing, so it skips the placement guards a clearing needs.
5. **An answered check is priced as a Strict batch.** One priced fact per check at 500 nano-USD
   per character, through the same spend pipeline and meter. Its record key is
   `evaluation:<key>`: the evaluation's idempotency key when it has one, so a retry is billed once,
   else a random one.
6. **Evaluation shapes the result.** The text is the input and output joined as langevals joins
   them; an empty one passes with no call. The result keeps the PII evaluator's shape: score is the
   number of findings at or over the threshold, details name each with its likelihood, and the
   raw response carries the findings and the masked text. The ingestion augmenter runs on it.
7. **The picker says why.** `listEvaluators` marks PII detection unavailable for an organization
   without a plan (with `upgrade: true`, so the card links to the plans page) or on a deployment
   with no model. `LANGWATCH_ENABLE_PRESIDIO` no longer decides the evaluator's availability.
8. **Strict trace redaction has no fallback.** A Strict batch, or a custom level's model-only
   identifiers, goes to the model only. When the model cannot answer it (no model on the
   deployment, an organization the routing refuses, a failed routing read, the breaker open, a
   timeout, a throttle, a refusal, a piece it cannot place, a full slot queue, or the step's
   five-minute deadline) the redaction step throws `PiiModelRedactionFailed` naming the reason.
   The span, log or metric event is retried by its queue and dead-lettered once its retries are
   spent; nothing is stored unredacted. The model's rollout flag and split flag are no longer read
   for redaction. Outside production, a deployment with no model leaves the native floor and marks
   the span incomplete, for local stacks.
9. **Routing refuses what it cannot price.** On Cloud, an organization on the free list is routed
   unpriced and one whose admin accepted the price is routed priced; any other Strict
   organization fails as `not_accepted`. Self-hosted, an organization without the Enterprise
   licence fails as `not_licensed`.
10. **A span is redacted up to 1,000,000 characters.** Each span, log record or metric point
    sends at most its first 1,000,000 characters to the model, split as decision 4 cuts it, its
    calls waiting in the slot queue. The value that crosses the limit keeps its redacted head
    followed by `[TRUNCATED]`; every value after it is stored as `[TRUNCATED]` alone.
11. **The alert is on model failures.** A failed redaction step increments
    `pii_model_redaction_failures{reason}` and logs at error with `event: pii_model_redaction_failed`,
    at most one line per reason and organization per minute per process, carrying the failure
    count. A failed check increments `pii_evaluation_model_failures{reason}` and logs at error
    with `event: pii_model_evaluation_failed`. Dead letters are counted by the queue itself.

## Rationale / Trade-offs

Putting the routing behind data-privacy keeps one place that decides who is on the model and who
pays. Failing a check instead of falling back means a result always comes from the same detector,
and a guardrail already has a policy for an evaluator that errors.

Splitting shares the process's split slots between trace redaction and checks. A long text waits
for a slot instead of failing, because failing a long text is not an answer anyone can act on; the
caller's deadline, or the redaction step's five minutes, bounds the wait. Only a full slot queue
(1,000 waiting calls) fails a text as `busy`.

Failing the step instead of storing a less redacted span trades latency for privacy: a model
outage delays Strict traces until the model answers, and the queue's dead letters keep what the
retries could not redact for an operator to replay. Truncating past 1,000,000 characters keeps
one step inside its deadline and never stores an unredacted tail.

Rate-limiting the error line keeps Loki usable during an outage; the counter keeps the exact
number.

## Consequences

- Paid organizations start paying for PII evaluator and guardrail calls at the PII rate, on the
  same meter as Strict redaction. Free organizations, and self-hosted ones without the licence,
  can no longer run the PII evaluator or guardrail.
- Self-hosted deployments with no `PII_REDACTION_MODEL_ENDPOINT` can no longer run the PII
  evaluator; the picker says so.
- The platform health probe runs a PII evaluation; its project's organization needs a paid plan.
- A Cloud organization on Strict that never accepted the price, and a self-hosted one without
  the licence, have their Strict spans fail until an admin accepts or the licence is added.
- A deployment without `PII_REDACTION_MODEL_ENDPOINT` cannot run Strict in production.
- The alert matches `pii_model_redaction_failed` and `pii_model_evaluation_failed`, and
  `pii_model_redaction_failures` beside the queue's dead-letter count.

## References

- ADR-201 (the model call is metered), ADR-207 (long spans are split)
- Spec: `modules/evaluation/specs/pii-evaluator-on-model.feature`
