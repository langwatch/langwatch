# ADR-265: Evaluator templates ship as code and turn on in bulk as online evaluations

**Date:** 2026-12-19

**Status:** Proposed

**Builds on:** [ADR-234](234-evaluator-engine-union.md) (the engine union on an evaluator),
[ADR-235](235-online-evaluation-query.md) (the query and the level),
[ADR-240](240-decision-model-judge-asks-several-questions-with-a-reason-on-fail.md) (a decision judge's questions and reasons),
[ADR-241](241-online-evaluation-daily-cap.md) (the daily cap),
[ADR-260](260-online-evaluation-conversation-level.md) (the conversation level and its end rule).

> One line: behind `release_online_evaluations_editor`, LangWatch ships evaluator templates as
> code in the evaluator module; `GET /api/evaluators/templates` lists them, and
> `POST /api/monitors/templates/apply` turns several on at once, each as an evaluator that records
> `templateId` and `templateVersion` plus an online evaluation on every match with a 1 USD daily
> cap. A template that reads a span needs its span named, or opens in the editor.

## Context

Plan rows 6.1 and 6.4 ask for a gallery of tested evaluators a team turns on in one click: the
conversation-level checks voice and support teams ask for ("Problem solved", "Caller frustration"),
trace-level checks for agents and copilots, and safety checks for prompt injection and harmful
content on the decision model. Every template must be an LLM judge, a decision model question,
code, or a deterministic query; none runs on a langevals evaluator. Customer copy never says
"runs".

## Decision

1. **Templates are code, owned by the evaluator module.** Each template is a value in
   `modules/evaluator/process/src/features/evaluator-templates/rules/`, parsed by
   `evaluatorTemplateSchema` (contract): an id, a version, the name and question, the level, its
   use cases and a `security` mark, the words people search for that its name and question do
   not say (`searchWords`: hallucination, jailbreak), the LangWatchQL statement it reads, an
   optional span slot and the judge (`llm_judge`, `decision`, `code` or `query`). The list order
   is the gallery order, most asked-for first. A unit test proves every prompt and code
   parameter reads only variables the query selects. Changing what a template judges bumps its
   version; evaluators already made keep the version they recorded.
2. **An evaluator records its template.** `Evaluator` gains nullable `templateId` and
   `templateVersion` (one additive migration). `create` refuses a template id none carries with
   `evaluator_template_not_found`. The previous release ignores both columns, so a rollback reads
   these rows unchanged; editing the evaluator keeps them.
3. **Turning on lives in the monitor module.** Monitor already depends on `EvaluatorApi`, so
   `MonitorApi.applyTemplates` reads each template through it, never the other way round. Every
   pick is checked first (the template exists, its span is named, its query describes as valid at
   its level), then each becomes an evaluator and an enabled online evaluation: sample 1, a 1 USD
   daily cap (none for a query judge, which calls no model), the conversation end rule of ADR-260
   at conversation level. A refusal during the checks creates nothing. A refusal while creating
   deletes the monitors and archives the evaluators the batch already made, each step tried on
   its own and logged when it fails; a monitor that fails to save archives the evaluator made
   for it. A taken name gets ` (2)` and up.
4. **Models.** An LLM judge runs on the editor's default model, a decision judge on
   `langwatch/instant-evals`, unless the request names others; a decision override must be a
   decision model.
5. **Span slots.** A template that judges one tool call writes `{{slot:span}}` in its query. The
   request names the span (filled as an escaped quoted literal), or is refused with
   `monitor_template_needs_span`. `GET /api/monitors/template-span-names` lists the tool span names
   the project sent in the last 7 days, read as the project; the editor offers them to pick one.
6. **One start page, which opens and does not turn on.** The page asks what to build, then lists
   the project's own evaluators and the templates; a category or a search shows only its list. A
   template LangWatch tested on labelled cases says so with its accuracy, read from
   `EVALUATOR_TEMPLATE_RESULTS` in the contract, which a unit test holds to the version, query and
   judge that ship. A card opens its template in the editor,
   unsaved, so a member sees what it judges and tests it before saving; nothing is ticked and
   turned on blind. `applyTemplates` stays the bulk path for the API and agents.
7. **Langy proposes from a description.** `evaluators.proposeTemplate` sends a plain description to the FAST feature
   key `evaluator.propose`, with the shipped decision templates as examples. The answer is
   template-shaped (name, question, level, query, judge) with no id. The browser tab holds it in
   session storage and `?proposal=<id>` only names it, so its words stay out of browser history
   and page analytics; it is saved only when the member saves it. It needs `evaluations:manage`. A
   failed call or an answer outside the schema is `ai_call_failed` for "Describe an evaluation".
8. **Start from a saved evaluator.** `?evaluator=<id>` opens the editor on an evaluator the project
   already has. The new online evaluation reuses that evaluator while its judge is unchanged; an
   edited judge, before the first save or on a retry after a refused save, creates a new
   evaluator, so a shared one is never overwritten. For code, a query that sends other inputs
   than the saved ones is an edited judge. Reuse follows the shared evaluator's latest version,
   so an edit someone else saves while the editor is open applies, as one made later would.
9. **Flag.** Everything rides `release_online_evaluations_editor`: with it off the template list
   is empty, span names and turning on refuse with `monitor_templates_not_enabled`, and a
   proposal refuses with `evaluator_templates_not_enabled`.

## Consequences

- Shipping a new template is a code change with its own test; no database seed or upgrade step.
- A template-born evaluator is an ordinary evaluator: it edits, versions and archives like any
  other, and the template id says where it came from.
- Safety templates judge on the decision model by default, so they run on LangWatch's hosted
  model and count against the 1 USD daily cap like any other judge.
