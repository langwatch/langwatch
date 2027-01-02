# ADR-285: A gateway guardrail names its evaluator and label

**Date:** 2026-12-24

**Status:** Accepted, behind `release_online_evaluations_editor`

> One line: a new guardrail names **an evaluator, a deploy label and what its variables read** (`input` or `output` of the call), only **decision, specialised and code** engines may run, and the guardrail's existing **failure mode** decides what a slow or failing evaluator does.

## Context

- A `GatewayGuardrail` row named an evaluator, and the check looked for that evaluator's enabled monitor with execution mode "As a Guardrail" to learn what to run. Setting up a guardrail took two screens, and disabling the monitor stopped the guardrail.
- The online evaluations editor works with evaluators, versions and labels. It has no execution mode to set.
- A guardrail holds a request open: at most 12 seconds before the model call and 12 after it ([ADR-190](./190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md)), 15 for PII Detection, 50 milliseconds on a stream chunk (`specs/ai-gateway/guardrails.feature`). A judge on a language model takes seconds on every call, and the caller waits for all of them.
- `EvaluationApi.checkGuardrail` already runs an evaluator inline with a deadline and records its cost. The guardrail API for customers uses the same operation.

## Decision

1. **The row holds the choice.** `GatewayGuardrail` gains `evaluatorLabel` (null runs the latest version), `variables` and `usesMonitor`. Virtual keys keep attaching guardrails by id, so a guardrail is still made once and turned on for many keys.
2. **How a guardrail runs is fixed when it is made.** `usesMonitor` is true on every existing row and on rows made with the flag off; those keep running their monitor, also when edited later. Rows made with the flag on run the evaluator at the label. Turning the flag off stops new ones and leaves saved ones running, so a flag change never changes what a live key enforces.
3. **An allow-list of engines, checked twice.** Decision, specialised and code engines run, except a decision model on a streamed chunk: it skips every chunk, so it would never check one. LLM judges, agents, deterministic evaluators and built-in evaluators that call one of the project's language models are refused with a reason. The save checks the version at the label. A retired check the upgrade turns into an LLM judge ([ADR-286](./286-language-detection-asks-a-decision-model.md)) counts as one before the upgrade moves it: choosing it, or changing the evaluator, label, variables or direction of a guardrail on it, is refused. A guardrail already saved on it keeps running, and its name, description and failure mode can be edited. An edit names the `updatedAt` its form was filled from, and is refused when the guardrail changed after it. The check repeats it, for the engine and for the required variables, because a label can move to another version after the save.
4. **Every variable reads one of two parts of the call.** `variables` maps each variable of the evaluator to `input` or `output`. The variables have the names the evaluator gives them, as on a guardrail call over REST or an SDK: the inputs a program declares, `input` and `output` on a built-in evaluator, and every name in a decision model's prompt, such as `{{policy}}`, which is then required. Before the model call only `input` exists. After it, `output` and, when mapped, `input`. A stream chunk has only `output`.
5. **The gateway sends the request with the reply only when it is read.** The key's configuration marks a response guardrail with `reads_request`. Without the mark the check carries the reply alone, as before, so prompts are not sent a second time for nothing. The configuration's version covers the guardrails a key runs, and an edit announces those keys, so a gateway that holds the key picks the mark up. A reply check that needs the request and does not get it has no verdict.
6. **The failure mode covers every way of having no verdict.** Too slow, down, archived, or a label that now names an engine off the list or a version whose required variables are not mapped: fail closed refuses the request and fail open lets it through. A guardrail that ran out of time or could not be read is a retryable refusal, not a block. A stream chunk with no verdict goes through; a block verdict still stops the stream. An evaluator that skips the call has not judged it, so a skip follows the failure mode too. A guardrail made on a monitor passes a skip, as before. A result with no pass, fail, score or label is no verdict on either kind, as on the REST route ([ADR-282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md)). One with only a label passes: its evaluator has no failing categories set. Each guardrail decides for itself, so one that is slow does not stop the others from running, and every pass without a verdict is recorded on the span.
7. **A label that names no version runs the latest version**, as it does for online evaluations.
8. **PII detection shows its price first.** The app shows the price before a guardrail moves to a version that detects personal data. The save asks `DataPrivacyApi.getPiiEvaluationAccess` and is refused with `pii_model_plan_required` without the paid plan or the licence, then `getPiiCheckTerms`, and is refused with `pii_checks_price_admin_only` until an organization admin accepted the price. The guardrail service asks this for every door: a guardrail created, moved to such a version, or attached to a virtual key. Nothing about the price is stored on the guardrail: whether a check is paid for is decided by data privacy when it runs. One made on a monitor follows [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md), decision 13.

## Rationale / Trade-offs

- Rejected: a label and variables on the virtual key's attachment. The same guardrail on five keys would then hold five copies, and moving one label would mean editing five keys.
- Rejected: moving existing rows to the new form. A monitor's settings can differ from its evaluator's, so the move could change what a live key blocks.
- Rejected: LLM judges within the same limit. Every caller of the key would wait seconds for the first token.

## Consequences

- One drawer sets up a guardrail, from the Guardrails page or from a virtual key.
- Two kinds of rows exist until the monitor execution mode is removed. `usesMonitor` is the only switch between them.
- Moving a label takes effect on the next check, without saving the guardrail again.
- The cost of a check is recorded under the guardrail's own id, or under the monitor's for the older rows.

## References

- [ADR-213](./213-the-pii-evaluator-runs-on-the-pii-redaction-model.md) (PII Detection's limit), `modules/gateway/specs/gateway-guardrail-evaluators.feature`, `specs/ai-gateway/guardrails.feature`
