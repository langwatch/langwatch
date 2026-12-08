# ADR-213: The PII evaluator and guardrail run only on the PII model, for paid organizations

**Date:** 2026-12-02

**Status:** Accepted (v2, 2026-12-08: a check over 1,000 characters is cut into small pieces, a throttled check waits for room, and a gateway request guardrail gives PII detection 4.5 s)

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
- The model's routing, breakers, split calls (ADR-207), usage log and spend recording live in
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
   the caller's deadline, also while a full model keeps throttling the check), a refusal, an answer without a list of findings or a full
   slot queue all answer `failed`. Evaluation turns it into an error result
   (`error_type: pii_model_<reason>`), so a guardrail follows its on-error policy. Nothing is
   billed for a failed check.
4. **Long texts are split, up to 1,000,000 characters.** A longer one is refused with
   `PiiTextTooLongError` (`pii_text_too_long`, 413), unless it is only whitespace, which passes
   with no call at any length. Trace processing refuses nothing: it redacts a
   span's, log record's or metric point's first 1,000,000 characters and stores `[TRUNCATED]` in
   place of the rest. Characters are UTF-16 code units (`text.length`) in the limit, the cuts and
   the bill, so an emoji outside the basic plane counts as two. Up to 1,000 characters is one call under the
   single-call breaker. A longer text is cut by ADR-207's rules into pieces of at most 1,000
   characters with 200 of overlap, as many as it needs, sent at the same time (decision 9 has their
   slots and breaker). A call waits in the slot queue while every slot is taken, until the caller's deadline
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
   at a time (ADR-207 decision 8), so there small pieces would only add up: up to 8,000 characters is
   one call, and a longer text is cut into pieces of 4,000, sent one after another.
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
9. **Checks have slots and a breaker of their own (v2).** Their pieces are the `check` context of
   `MODEL_CALL_RULES`, beside `single` and `split`: 40 slots per process, at most 10 of them at once
   for one check, so a very long check leaves slots for the short ones. The check breaker opens after
   8 timeouts without an answer between them, for 1 minute. A throttle never opens it, as with the
   single-call breaker: it says that the model is full, not that it is down. Trace redaction keeps
   its 8 split slots and its breaker. So long spans and checks neither wait for each other nor fail
   each other. A call the caller's deadline cuts holds its slot for 3 s after the cut, as the
   model may still be running the piece, which takes about 2 s. For redaction that is 60 s (ADR-207 decision 9), but a gateway guardrail gives up
   after 4.5 or 5 s, or as soon as another guardrail blocks, and four such checks would otherwise hold
   all 40 slots for a minute. A call that meets our own 50 s cap still holds its slot for 60 s.
10. **A throttled check waits for room until its caller's deadline (v2).** A throttled call, the one
    call of a short check or a piece of a longer one, waits 250 to 500 ms and is sent again, the wait
    doubling up to 4 to 8 s (jittered, holding no slot). A throttle uses up no try: a timeout or a
    refusal is still tried once more. The waits end at the caller's deadline, or at the 5 minutes of
    decision 4, and the check then fails as `timeout`, as for anything else it was waiting for. An
    open breaker still ends a check at once. Over HTTP a throttle cannot be told from other refusals,
    so there it gets the one retry and no wait.
11. **A gateway request guardrail gives PII detection 4.5 s (v2).** The control plane stops other
    request guardrails, and the lookups before any evaluator is known, at 800 ms. One piece takes about
    2 s, so at 800 ms a fail-closed PII guardrail would refuse nearly every request and a fail-open one
    would check nothing. 4.5 s ends inside the data plane's own 5 s. The evaluator's id is
    `PII_DETECTION_EVALUATOR` in the evaluator contract, which the gateway reads. With both kinds on one
    request, the others still stop at 800 ms and the answer waits for PII detection, so that its block
    (403) wins over a fail-closed guardrail with no verdict (503). Such a 503 can come up to 3.7 s later
    than it would alone. Rejected: answering the 503 at 800 ms, because a client retries a 503 and the
    text PII detection would have blocked is sent again.

## Why 1,000 characters with 200 of overlap

The model's time grows with the length of a call. One warm call was measured at about 2.1 s for 1,000
characters, 10 s for 4,000 and 21 s for 7,700. The time of a cut check is an estimate from that curve,
not a measurement of the code: one check at a time, each piece on a warm environment of its own.

| cut          | 4,000 characters, p50 / p95 | 8,000 characters, p50 / p95 | calls at 8,000 | false names, 48 labelled texts |
| ------------ | --------------------------- | --------------------------- | -------------- | ------------------------------ |
| one call     | 10.1 / 11.3 s               | 22.2 / 23.7 s               | 1              | 122                            |
| 2,000 by 200 | 4.9 / 8.1 s                 | 5.1 / 8.2 s                 | 5              | 129                            |
| 1,000 by 200 | 2.2 / 3.6 s                 | 2.3 / 3.6 s                 | 10             | 206                            |
| 500 by 200   | 1.4 / 2.1 s                 | 1.8 / 2.1 s                 | 27             | 408                            |

- **What it finds was measured** on 48 labelled texts of 151,388 characters with the real model. At
  1,000 by 200 it found all 469 names, as one call did. Of 143 values that are neither names nor places
  it found 137 against 134: four more, and one fewer. Of 111 places it found 84 against 63.
- **What it costs is false names**, 122 to 206, because the model has less text around each word. This
  only reaches a check that asks for names, which the evaluator does not by default.
- **The compute** of a check is about the same: an estimated 20.6 s against 22.5 s at 8,000 characters.
- **500 was rejected**: false names more than tripled.
- **The estimate needs warm environments.** The same check with only 4 free warm environments and 8
  slots is estimated at 7.5 s p50 and 11.3 s p95.

## Rationale / Trade-offs

Putting the routing behind data-privacy keeps one place that decides who is on the model and who
pays. Failing a check instead of falling back means a result always comes from the same detector,
and a guardrail already has a policy for an evaluator that errors.

A long check waits for a slot instead of failing, because failing a long text is not an answer a customer can act on; the
caller's deadline bounds the wait. Every call waits for a slot of its own and a check queues at
most 10, so checks take turns. A check
does not wait for an open breaker: it fails before it queues for a slot, and leaves the queue when
the breaker opens. Only a full slot queue (10,000 waiting calls) fails a check as
`busy`.

Rate-limiting the error line keeps Loki usable while the levels that run Presidio by design still
exist; the counter keeps the exact number.

Several calls fail more often than one, because a cut check needs every piece. That is why a throttle
waits. If each try is throttled with the same chance `p`, independently, ten pieces with one retry at
once fail with `1 - (1 - p²)^10`: 2.5% at `p` = 5%, 9.6% at 10% and 34% at 20%. With the waits, a piece
of a 4.5 s guardrail is sent three or four times early enough to be answered in about 2 s. The check
then fails with 0.12% or less at 5%, 1% or less at 10% and 7.7% or less at 20%. These are calculated,
not measured, and the tries of a piece are not fully independent.

## Consequences

- A check of 1,001 to 8,000 characters is answered from the merge of its pieces, as longer ones were
  already. The score and the details count merged findings per entity, where one call also lists a
  name inside a longer one, so a count can be lower. For a JSON text the offsets are the findings' own
  instead of the whole text. The masked text keeps the text's own line breaks and the whitespace at its
  edges, and is missing when a piece cannot be placed (decision 4).
- A check is several calls, so `pii_checks` and the evaluation duration metric count each of them. The
  bill does not change: one priced fact for the text's own characters.
- 25 processes may now have 1,200 piece calls in flight (8 split and 40 check slots each), above the
  model's reserve of 300 (ADR-207). Past the reserve, calls are throttled.
- PII detection on a gateway request adds about 2 s to it, and 4.5 s at most. A check runs 10 pieces at
  once, so 4.5 s is enough for about 8,000 characters and at best twice that (an estimate). A longer
  prompt, with its tools and earlier messages, can run out of time and then follows the failure mode.
  Response guardrails have 5 s and the same limit.
- A stream chunk guardrail has 50 ms and always fails open, so PII detection on it checks nothing.
- A check without a deadline of its caller, such as an online evaluation, can wait up to 5 minutes for a
  full model.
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
