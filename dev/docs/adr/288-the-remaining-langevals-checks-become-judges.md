# ADR-288: The remaining langevals checks become judges

**Date:** 2026-12-27

**Status:** Accepted. Extends [ADR-286](./286-language-detection-asks-a-decision-model.md) and amends decision 2 of [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md).

> One line: eleven evaluators leave the catalogue, and each one becomes a judge with a prompt the member can read and edit.

## Context

- The langevals service still answers eleven evaluators that ask one plain question about a text: `azure/content_safety`, `azure/jailbreak`, `azure/prompt_injection`, `openai/moderation` and, under `langevals/`, `off_topic`, `competitor_llm`, `competitor_llm_function_call`, `query_resolution`, `sentiment`, `similarity` and `llm_answer_match`.
- Their prompts and thresholds are fixed in Python, so a member cannot see what was asked.
- The service can only be removed once no evaluator needs it.
- The three Azure checks need the project's own Azure Safety keys. On the hosted product moderation never received a key. Such checks were skipped on every run, so they never judged anything.

## Decision

1. **Eleven rows in `RETIRED_EVALUATORS`.** Everything ADR-286 says about a retired id holds for them: out of the catalogue, one table read by the call and by the upgrade, the judge's result, the judge's price, and the model it asks: LangWatch Instant or the project's own decision model, or the project's normal model where there is neither.
2. **The settings go into the question.** The categories that are on, the severity threshold in words, the topics, the company and its competitors, the reference text and the saved prompt. A setting's text that looks like a variable is not read as one. Settings under which the old check could fail nothing (every category off, no competitor listed, a severity above the scale) ask a question that is always answered false, and off topic with no allowed topic still fails every message.
3. **Each question keeps the pass and fail of the old check.** Off topic answers one of the topics or `other`, and `other` fails. Sentiment answers `positive`, `negative` or `neutral` and neither passes nor fails, as before.
4. **A check that never judged is not switched on.** An Azure check in a project with no Azure Safety keys, and moderation where no OpenAI key was set up for it, keep the skipped result when they are called. The upgrade leaves the evaluator with the reason `never_judged` and switches off its online evaluations.
5. **A guardrail of such a check still lets the text through**, as it did. Any other skip or error answers `passed: false` with the editor flag on, and `passed: true` as before with it off (decision 7 of ADR-286).
6. **A tenant step of its own.** `monitor:move-dropped-evaluators` runs the same move as `monitor:move-retired-evaluators`, so an organization that finished the earlier step gets the later rows too. It is enrolled like the earlier step: every organization moves by itself, on Cloud and self-hosted (decision 8 of ADR-274).

## Consequences

- The checks that called Azure or OpenAI for free now cost what one question costs, and the text goes to the judge's model.
- The score is 1 on a pass and 0 on a fail. Content safety gave a severity, moderation a probability and similarity a distance, so a chart or an automation on those scores needs a look. Sentiment gives a label and no score.
- A question names a text that may be missing inside `{% if name %}`, so a check of the input or the output still runs with one of the two.
- Before the model call the AI Gateway runs a judge only on a decision model. A gateway guardrail on requests that uses an Azure check, moderation or similarity does not run after the upgrade where the project has no decision model, and its failure mode decides. The upgrade guide says to set one first. After the model call an LLM judge runs too.
- No judge checks a single streamed chunk. A gateway guardrail that ran one of these checks on streamed chunks checks the whole answer instead, and the gateway holds the stream until then ([ADR-295](./295-a-streamed-answer-is-held-for-a-slow-guardrail.md)). An exact check that needs the code sandbox is held the same way. The upgrade guide says so.
- A chart grouped by the label shows the judge's answer from the upgrade on.
- An online evaluation of a check that never judged is off after the upgrade. It can be switched on again once its keys are there, or replaced by a judge.

## Alternatives

- **Call Azure and OpenAI from TypeScript.** Three more integrations to keep for checks one question answers.
- **Move the checks that never judged as well.** They would start judging, and costing, without anyone asking for it.

## References

- [`modules/evaluator/specs/retired-evaluators.feature`](../../../modules/evaluator/specs/retired-evaluators.feature)
- [`modules/evaluator/specs/evaluator-move-to-engines.feature`](../../../modules/evaluator/specs/evaluator-move-to-engines.feature)
