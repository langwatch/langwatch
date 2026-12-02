# ADR-211: The PII evaluator and guardrail run on the PII redaction model, routed and priced by data-privacy

**Date:** 2026-12-02

**Status:** Accepted

> One line: a `presidio/pii_detection` evaluation or guardrail check asks data-privacy's
> `evaluatePiiOnModel` first; data-privacy routes it as it routes a Strict batch, calls the model
> and records the answered call at the PII rate (ADR-201). Anything it does not answer runs on
> Presidio in langevals as before, at no charge.

## Context

- Strict trace redaction runs on the PII redaction model for routed organizations and is priced
  per character (ADR-201). The PII evaluator and guardrail still run Presidio in langevals, so a
  check can miss what Strict redaction catches on the same text.
- The model answers the same exchange as langevals' Presidio evaluator: route
  `/presidio/pii_detection/evaluate`, body `{ data: [{ input }], settings: { entities,
min_threshold } }`, and a result with the findings and the anonymized text.
- The model's routing (flag, licence, free list, admin acceptance), breaker, usage log and spend
  recording live in data-privacy. Evaluation may only reach data-privacy through its `*Api`.

## Decision

1. **A new `DataPrivacyApi` operation, `evaluatePiiOnModel`.** It takes one text, the entities
   and the threshold, and an optional request key. It answers `answered` with the model's findings
   and anonymized text, or `not_routed`. It never throws.
2. **Routing is the Strict batch's routing.** The same `release_pii_redaction_model_enabled`
   flag, the Enterprise licence self-hosted, and on Cloud the free list or an organization admin's
   acceptance of the price. The project's own PII redaction level plays no part: the evaluator is
   a check the customer asked for, not trace storage.
3. **One call, under the single-call breaker.** A text over 8,000 characters is not split; it
   goes to Presidio. A timeout, throttle, refusal or an answer without a list of findings is
   `not_routed` and opens the breaker as a Strict batch would.
4. **An answered call is priced as a Strict batch.** One priced fact per check at 500 nano-USD
   per character of the text sent, free-list organizations at zero, through the same spend
   pipeline and meter. Its record key is `evaluation:<key>`: the evaluation's idempotency key when
   it has one, so a retried evaluation is billed once, else a random one, so two checks of the same
   text are two calls.
5. **Evaluation shapes the result.** The text is the input and output joined as langevals joins
   them. Settings take the evaluator's defaults. The result is the Presidio evaluator's: score is
   the number of findings at or over the threshold, details name each with its likelihood, and the
   raw response carries the findings and the anonymized text. The ingestion augmenter runs on it
   as on any other result.
6. **Evaluation depends on data-privacy as a peer.** data-privacy depends on no module that
   reaches evaluation, so the edge closes no peer cycle.

## Rationale / Trade-offs

Putting the routing behind data-privacy keeps one place that decides who is on the model and who
pays, so an organization's evaluator and its trace redaction can never disagree about either.
Returning `not_routed` instead of running Presidio inside data-privacy leaves evaluation's
langevals path, with its retries, staging and cost reporting, exactly as it was for everyone the
model does not answer.

Not splitting long texts keeps an evaluator check to one call and one latency budget, which a
guardrail on the request path needs. The cost is that a text over 8,000 characters is checked by
Presidio.

## Consequences

- Organizations on the model start paying for PII evaluator and guardrail calls at the PII rate,
  on the same meter as Strict redaction. The free list stays free.
- The model's usage log and fallback metrics now count evaluator calls beside Strict batches.
- `PiiDetectionRequest` carries an optional `minThreshold`; the redaction pass still sends 0.5.

## References

- ADR-201 (the model call is metered), ADR-207 (long spans are split, here they are not)
- Spec: `modules/evaluation/specs/pii-evaluator-on-model.feature`
