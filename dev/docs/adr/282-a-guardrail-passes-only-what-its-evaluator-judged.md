# ADR-282: A guardrail passes only what its evaluator judged

**Date:** 2026-12-24

**Status:** Proposed. Behind `release_guardrails_block_unjudged`, off by default. With it on, supersedes the "other guardrails pass on a failure" rule kept by [ADR-213](./213-the-pii-evaluator-runs-on-the-pii-redaction-model.md), version 4.

> One line: with the flag on, a guardrail call over REST or an SDK takes the variables its evaluator declares, answers within 30 seconds, and says `passed: true` only for content its evaluator judged.

## Context

- `POST /api/guardrails/{evaluator}/evaluate` and an evaluate call with `as_guardrail` block a live request on one boolean.
- Without this rule a guardrail that errored, timed out or had nothing to read answered `passed: true`. Only PII detection did not (ADR-213).
- A call could wait up to 95 seconds for its judge, longer than most chat requests are allowed to take.
- Installed Python SDKs turn every failed HTTP call into `passed: true` on the client. An error status therefore opens the guardrail there, whatever the body says.
- A Deterministic evaluation is a query over stored results, and a batch evaluation judges a window of traces. Neither can judge a request that is still waiting.

## Decision

1. **A switch of its own.** The rules below apply while the project has `release_guardrails_block_unjudged` on. It is off by default, on Cloud and self-hosted: an application that blocks on `passed: false` must not start to refuse requests because of an upgrade, so somebody has to ask for it. With it off, or when the flag cannot be read within 2 seconds, every call answers as before, whether or not the project has `release_online_evaluations_editor` on: a judge that fails lets the request through, a call that leaves out a required field is refused with a 400, and `thread_id` and variables at the top level of the body are not read. A check the upgrade moved to a judge answers as it did by its old id, and a judge on an Azure model stays on langevals ([ADR-292](./292-no-evaluator-falls-back-to-langevals.md), decision 7). Point 7 is the one rule that follows the editor's flag. One more case does not pass: a code or workflow evaluator that got no free slot to run in answers `passed: false` with the switch off too, as a timeout does.
2. **Not judged is not passed.** An evaluator that errors, throws, skips or is not found, a judge whose provider refuses included, or that answers no pass, fail, score or label, answers `passed: false` with a `code` and a reason. An evaluation someone switched off still answers `skipped` with `passed: true`: it was turned off on purpose. So does a guardrail call to a PII evaluator by its own slug when all its guardrails are off, and a PII guardrail that is not paid for (ADR-213).
3. **These answers are HTTP 200.** The status is 200 so that installed SDKs read the body. A call cut by a deploy stays a retryable 499, now with `passed: false`. Authentication, size and malformed body refusals, and a key that may not run evaluations, stay 4xx, because they happen before the guardrail is known.
4. **Two deadlines.** The evaluator is stopped at 28 seconds and its timeout is recorded. The whole call answers at 30 seconds, also when the time went to reading the flag or finding the evaluator. A verdict waits at most 1 second for its cost and its record to be written; after that it is answered and they are written behind the answer. A refused cost write does not change the verdict.
5. **Variables.** The keys of the body are the variables, unless the body has `data`. Declared inputs, required fields and the names in a judge's prompt must be sent, or the call answers `evaluator_missing_field`. A built-in evaluator that requires no field needs content in at least one of its own. An LLM judge runs in the app ([ADR-238](./238-online-llm-judge-runs-in-typescript.md)), which fills the names in its prompt and judges a call that sends only those. A judge asked about an image runs in the app too, and reads the named variables beside it.
6. **`thread_id` fills `conversation`.** Only a judge, and an evaluator that takes a conversation, reads the thread. Right before the read the handler has the door ask for `traces:view`, and a refusal answers `passed: false`. When what the evaluator reads of the thread, its transcript or its turns, holds content hidden from the calling key, it is not judged. A conversation in the call wins. A judge whose prompt does not name it reads it as a context. A thread with nothing stored counts as missing, unless the call sends other content: then it is the first message.
7. **`engine_not_realtime`.** These kinds came with the editor, so they are refused while `release_online_evaluations_editor` or the switch is on. A Deterministic, topic clustering or batch evaluation is refused by name: as `passed: false` on a guardrail call, and as a 422 on a plain evaluate call.

## Consequences

- With the switch on, a judge outage blocks the requests its guardrails protect. That is what a guardrail is for, and the docs say so. With it off, nothing an upgrade changes makes a guardrail block.
- The guardrails drawer shows code that sends `thread_id` only while the switch is on. Otherwise its code sends the turns of the conversation.
- A guardrail on a virtual key follows its own failure mode ([ADR-285](./285-a-gateway-guardrail-names-its-evaluator-and-label.md)) and keeps answering as before the editor, whatever this switch says. Calls that are no guardrail are not touched.
- A new Python SDK keeps `passed: false` from a failed answer. An older one still passes on a 4xx or a dropped connection, because it never learns the answer. A network failure still passes in the new one too: the SDK cannot know whether the project has the flag.
- `trace_id`, `span_id`, `thread_id`, `evaluation_id`, `evaluator_id`, `name`, `settings` and `as_guardrail` cannot be variables at the top level. They can under `data`.
- A judge that answers a score and no verdict still passes, as before. So does one that answers a category and has no failing categories set: guardrails made before failing categories existed label their traffic this way. To block on a category, set the categories that fail.

## References

- Feature file: `modules/evaluation/specs/guardrail-api.feature`
- [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md)
