# ADR-231: OpenTelemetry's gen_ai.evaluation.result is the one shape evaluations are sent in

**Date:** 2026-12-10

**Status:** Accepted

> One line: an evaluation sent on a trace is a **`gen_ai.evaluation.result`** event (span event or log
> record) with the semantic-convention attributes plus a **`langwatch.evaluation.*` extension** for what the
> convention lacks; the older SDK event **`langwatch.evaluation.custom`** is rewritten into that shape in one
> place, so one parser reads both and older senders store exactly what they stored before.

## Context

- OpenTelemetry's GenAI semantic conventions (v1.38.0) define one event for an evaluation,
  `gen_ai.evaluation.result`, with `gen_ai.evaluation.name` (required), `gen_ai.evaluation.score.value`,
  `gen_ai.evaluation.score.label`, `gen_ai.evaluation.explanation`, `gen_ai.response.id` and `error.type`.
  LangWatch reads it from log records and span events since langwatch/langwatch#10267.
- Our Python, TypeScript and Go SDKs sent their own span event, `langwatch.evaluation.custom`, with a JSON
  payload in `json_encoded_event`. It was read by a second parser in
  `trace-custom-evaluation-sync.subscriber.ts`, so two shapes meant two sets of rules.
- The convention has no attribute for a pass or fail, a cost, a skipped status, a stable evaluation id, an
  evaluator id or a guardrail flag. A score label is the evaluator's own word, so it is never read as a verdict.
- Old SDK versions keep sending the older event for years, and a span can be delivered more than once. The ids
  the older parser gave (the sender's `evaluation_id`, or `eval_md5_` of the trace id and the parsed payload)
  must not change, or a redelivery after the deploy would store a second evaluation.

## Decision

We read every evaluation through one parser, `otelEvaluationReports`
(`modules/evaluation/process/src/rules/otel-evaluation-result.rules.ts`), over a flat map of these attributes:

| Attribute                                                                | Stored as                                                     | Notes                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `gen_ai.evaluation.name`                                                 | evaluator name                                                | Required; absent or blank means no evaluation                        |
| `gen_ai.evaluation.score.value`                                          | score                                                         | A value that is not a finite number is no score                      |
| `gen_ai.evaluation.score.label`                                          | label                                                         | Never a pass or fail                                                 |
| `gen_ai.evaluation.explanation`                                          | details                                                       |                                                                      |
| `gen_ai.response.id`                                                     | inputs `gen_ai.response.id`                                   |                                                                      |
| `error.type`                                                             | status `error` when no status is named; error when no message |                                                                      |
| `exception.message`                                                      | error                                                         | `error.message` (semantic conventions v1.39 and earlier) is read too |
| `exception.stacktrace`                                                   | error details                                                 |                                                                      |
| `langwatch.evaluation.id`                                                | evaluation id                                                 | Without it: `eval_otel_` of trace, span, name and the event's place  |
| `langwatch.evaluation.evaluator_id`                                      | evaluator id                                                  | Without it: the autoslug of the name; a blank one is kept as sent    |
| `langwatch.evaluation.status`                                            | status                                                        | `processed`, `skipped` or `error`; wins over `error.type`            |
| `langwatch.evaluation.passed`                                            | passed                                                        | `true` or `false` only                                               |
| `langwatch.evaluation.is_guardrail`                                      | guardrail flag                                                |                                                                      |
| `langwatch.evaluation.cost.amount`, `langwatch.evaluation.cost.currency` | CostUsd                                                       | Recorded when the currency is USD or absent                          |
| `langwatch.evaluation.type`                                              | not stored                                                    | Kept on the event; SDK-reported runs stay evaluator type `custom`    |
| `langwatch.evaluation.cost_id`                                           | cost id                                                       | Carried over from the older payload                                  |

Only a `processed` run keeps a score, label or pass. The older event is an alias:
`customEvaluationAttributes` (`langwatch-evaluation-custom.rules.ts`) parses its payload with the same schema as
before and writes these attributes, with the id the older parser gave (`evaluation_id`, else the same
`eval_md5_` hash) as `langwatch.evaluation.id`, and an `error` object as `error.type` `_OTHER` plus
`exception.message` and `exception.stacktrace`. A frozen copy of the older parser in
`rules/__tests__/langwatch-evaluation-custom.rules.unit.test.ts` proves the reports are equal field for field.

Our SDKs send `gen_ai.evaluation.result` as a span event on the span they evaluated, with the extension
attributes, through their unchanged public APIs (`add_evaluation`, `addEvaluation`, `RecordEvaluation`).
The span normaliser maps the first evaluation event of either name to the span's `gen_ai.evaluation.*`
attributes, as it did for the older event.

## Rationale / Trade-offs

Rewriting the older event into the standard one, instead of the reverse, makes the standard the thing every
rule is written against, so a new rule (a status, a cost) lands once. The alias keeps the exact md5 id rather
than moving older events onto the `eval_otel_` scheme, because an evaluation reported before the deploy and
redelivered after it must collapse into the same run.

The explanation goes to Details, not to the Reason column (langwatch/langwatch#10491): Reason holds a short
reason code a judge gives on a fail, and an explanation is free text.

`langwatch.evaluation.type` is not stored as the evaluator type. Every SDK-reported run is `custom` today, the
REST collector path writes the same value, and storing a sender's free-form type there would make an
SDK-reported run look like a platform evaluator of that type. The older payload's `cost` and `timestamps` were never read and still are not.

Two edges of the older parser are not kept: a payload whose `name` or `evaluation_id` is an empty string. The
first is now no evaluation (the convention requires a name), the second gets a derived id.

## Consequences

- One parser and one set of scenarios (`modules/evaluation/specs/otel-evaluation-result.feature`) cover both
  events, from spans and from log records.
- SDK-reported runs can now record CostUsd.
- An exporter from any OpenTelemetry SDK can send everything our SDKs send by adding the extension attributes.
- The older event stays read for as long as any SDK version that sends it is in use; removing the alias is a
  separate decision.

## References

- Related ADRs: none (the convention support is langwatch/langwatch#10267)
- langwatch/langwatch#10267 (reads `gen_ai.evaluation.result`), langwatch/langwatch#10491 (result columns)
- https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-events/
