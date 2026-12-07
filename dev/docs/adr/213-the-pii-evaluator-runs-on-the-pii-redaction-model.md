# ADR-213: The PII evaluator and guardrail run only on the PII model, for paid organizations

**Date:** 2026-12-02

**Status:** Accepted

> One line: a `presidio/pii_detection` evaluation or guardrail check always runs on the LangWatch
> PII model through data-privacy's `evaluatePiiOnModel`, billed per character for paid
> organizations and free for the ones on the PII redaction free list. Every other organization gets an
> upgrade error. Presidio never answers a
> check, and every Presidio PII call that remains elsewhere logs at error and is counted.

## Context

- Strict trace redaction runs on the PII model for routed organizations and is priced per
  character (ADR-201). The PII evaluator and guardrail ran Presidio in langevals, so a check could
  miss what Strict redaction catches on the same text.
- The model answers the same exchange as langevals' Presidio evaluator: route
  `/presidio/pii_detection/evaluate`, body `{ data: [{ input }], settings: { entities,
min_threshold } }`, and a result with the findings and the anonymized text.
- The model's routing, breaker, split slots (ADR-207), usage log and spend recording live in
  data-privacy. Evaluation may only reach data-privacy through its `*Api`.

## Decision

1. **Two `DataPrivacyApi` operations.** `evaluatePiiOnModel` takes one text, the entities, the
   threshold, an optional request key and the caller's signal. It answers `answered` with the
   findings and the masked text, or `failed` with a reason, and throws `PiiModelPlanRequiredError`
   (`pii_model_plan_required`, 402) for an organization without a plan.
   `getPiiEvaluationAccess` tells the evaluator picker the same routing without a call.
2. **Routing is by the free list, then the plan.** On Cloud, an organization on
   `release_pii_redaction_model_free` (ADR-201) is routed at price zero on any plan, so the ones that
   already used the PII evaluator keep it. Otherwise an organization whose active plan is not free is
   routed and priced. Self-hosted, the Enterprise licence routes it unpriced, as for Strict
   redaction. The model flag and the price acceptance are not read for a check: they gate the trace
   redaction rollout, and a check without Presidio behind it has nowhere else to go.
3. **Never Presidio.** No model on the deployment, the breaker open, a timeout (the model's, or
   the caller's deadline), a throttle, a refusal, an answer without a list of findings or a full
   split queue all answer `failed`. Evaluation turns it into an error result
   (`error_type: pii_model_<reason>`), so a guardrail follows its on-error policy. Nothing is
   billed for a failed check.
4. **Long texts are split, up to 1,000,000 characters.** A longer one is refused with
   `PiiTextTooLongError` (`pii_text_too_long`, 413), unless it is only whitespace, which passes
   with no call at any length. Trace processing refuses nothing: it redacts a
   span's, log record's or metric point's first 1,000,000 characters and stores `[TRUNCATED]` in
   place of the rest. Characters are UTF-16 code units (`text.length`) in the limit, the cuts and
   the bill, so an emoji outside the basic plane counts as two. Up to 8,000 characters is one call under the
   single-call breaker. Longer texts are cut by ADR-207's rules (4,000-character pieces,
   200-character overlaps) into as many calls as they need, run on the split slots under the split
   breaker. A call waits in the slot queue while every slot is taken, until the caller's deadline
   (the guardrail's deadline, the evaluation's signal) or at most 5 minutes, the evaluator's
   timeout; then the check fails as `timeout`. A deadline the caller set says nothing about the
   model, so a call it cuts neither opens nor closes a breaker; a probe it cuts is given back, so
   the next call may try the model at once. An answer that arrives after the deadline still fails
   the check as `timeout`, unbilled and not retried, but it settles the breaker as an answer does. The same deadline covers reading the
   organization's plan, so a caller who stops during it is answered at once. Every character is billed. The pieces' findings are shifted
   into the text's offsets, in code points, and merged where the overlap repeats them, and a name one
   piece found is a finding wherever else it stands in the text (ADR-207 decision 7). A piece's
   offsets are used under the guards a redaction span has (ADR-207 decision 5). Where they fail,
   each finding of the piece is kept and covers the whole piece, so a check never passes because a
   finding could not be placed, and the answer has no masked text. A single call's offsets have the
   same guards, and it keeps the model's own masked text. An HTTP endpoint answers one request
   at a time (ADR-207 decision 8), so there the pieces are sent one after another.
5. **An answered check is priced as a Strict batch.** One priced fact per check at 500 nano-USD
   per character, through the same spend pipeline and meter. Its record key is
   `evaluation:<key>`: the evaluation's idempotency key when it has one, so a retry is billed once,
   else a random one.
6. **Evaluation shapes the result.** The text is the input and output joined as langevals joins
   them; an empty one passes with no call. The result is the Presidio evaluator's: score is the
   number of findings at or over the threshold, details name each with its likelihood, and the
   raw response carries the findings and the masked text. The ingestion augmenter runs on it.
7. **The picker says why.** `listEvaluators` marks PII detection unavailable for an organization
   without a plan (with `upgrade: true`, so the card links to the plans page) or on a deployment
   with no model. `LANGWATCH_ENABLE_PRESIDIO` no longer decides the evaluator's availability.
8. **Every remaining Presidio PII call is visible.** Trace redaction batches that Presidio
   analyses (Strict fallbacks, and the levels that run Presidio by design) increment
   `pii_presidio_calls{level}` and log at error with `event: pii_presidio_called` and the message
   `PII check ran on Presidio at level <level>`, at most one line per level per minute per
   process, carrying the batch count. The message differs per level so a Strict fallback is its
   own error signature. Evaluator failures count in `pii_evaluation_model_failures{reason}`.

## Rationale / Trade-offs

Putting the routing behind data-privacy keeps one place that decides who is on the model and who
pays. Failing a check instead of falling back means a result always comes from the same detector,
and a guardrail already has a policy for an evaluator that errors.

Splitting shares the process's split slots with trace redaction. A long check waits for a slot
instead of failing, because failing a long text is not an answer a customer can act on; the
caller's deadline bounds the wait. Every call, a check's or a trace redaction span's, waits for a
slot of its own and spans queue at most 8 calls each (ADR-207 v7), so a check is served in turn
beside them. Trace redaction runs in the worker and a guardrail in the api process, so a guardrail
never queues behind a redaction span; an online evaluation, which runs in the worker, can. A check
does not wait for an open breaker: it fails before it queues for a slot, and leaves the queue when
the breaker opens. Only a full slot queue (10,000 waiting calls) fails a check as
`busy`.

Rate-limiting the error line keeps Loki usable while the levels that run Presidio by design still
exist; the counter keeps the exact number.

## Consequences

- Paid organizations start paying for PII evaluator and guardrail calls at the PII rate, on the
  same meter as Strict redaction, unless they are on the free list. Free organizations off the list, and self-hosted ones without the licence,
  can no longer run the PII evaluator or guardrail.
- Self-hosted deployments with no `PII_REDACTION_MODEL_ENDPOINT` can no longer run the PII
  evaluator; the picker says so.
- The platform health probe runs a PII evaluation; its project's organization needs a paid plan
  or the free list.
- The prod "New Error Signature" Grafana alert fires the first time each level's line appears in
  24 hours; a dedicated alert on `pii_presidio_calls{level="strict"}` can follow.

## References

- ADR-201 (the model call is metered), ADR-207 (long spans are split)
- Spec: `modules/evaluation/specs/pii-evaluator-on-model.feature`
