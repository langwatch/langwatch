# ADR-271: Online evaluations move to LangWatch engines and trace queries by two tenant steps

**Date:** 2026-12-22

**Status:** Proposed

**Builds on:** [ADR-234](234-evaluator-engine-union.md) (the engine union, amended below),
[ADR-239](239-online-evaluation-trace-matching.md) (the stored match plan),
[ADR-213](213-the-pii-evaluator-runs-on-the-pii-redaction-model.md) (the PII model),
[ADR-260](260-online-evaluation-conversation-level.md) (the conversation level),
[ADR-266](266-topic-move-to-evaluation.md) (the topic move, the same rollout shape),
[ADR-202](202-ops-agent-access.md) (ops functions).

> One line: the tenant step `evaluator:move-to-engines` gives every langevals evaluator it can move
> exactly a LangWatch engine, as one new system version; the tenant step `monitor:move-to-queries`
> gives every trace-level online evaluation with empty preconditions the query that judges the same
> traces. Everything else is left as it is, with a reason in the report. Nothing is disabled,
> nothing is re-judged, and only language detection changes how it is billed.

## Context

Plan row 9.2 moves online evaluations off langevals and off preconditions, so langevals can be
removed (row 9.3). Evaluators today name a langevals type in `config.evaluatorType` and store no
engine (ADR-234 rule 7 records one only with `release_online_evaluations_editor` on). Online
evaluations choose traces by preconditions; the query and its match plan (ADR-235, ADR-239) are
only written by the new editor.

A move has to keep five things true. Nothing that judged on main stops judging, or starts judging
other traces. Billing never changes silently. No already judged text is judged again. Sources are
copied, never moved (preconditions and old versions stay). The previous release reads and runs
every row the move writes, and so does this release with the editor flag turned off.

## Decision

1. **Two tenant steps on the organization axis.** Both are `kind: "tenant"`, `mode: "background"`,
   `tenants: "organization"`, with no `after`. Each is level-triggered and order independent: the
   monitor step moves its monitors' evaluators first through `EvaluatorApi.moveToEngines`, so its
   report is the one that counts. A second pass changes nothing. A dry run writes nothing and
   reports what a pass would do. Neither step sends an evaluation command.

2. **The evaluator step.** Candidates are non-archived evaluators of `type: "evaluator"` whose
   config names a langevals-run type. Native, code, workflow, `langwatch/query` and topic clustering
   evaluators are not candidates and are not reported.

   | Type                                                                                      | Outcome                                                                    | Written version                                                                                                                  |
   | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
   | `langevals/llm_boolean`, `llm_score`, `llm_category`                                      | moved                                                                      | same config; stored engine from `deriveEvaluatorEngine` (`llm_judge`, or `decision` when `settings.model` is a decision model)   |
   | `presidio/pii_detection`                                                                  | moved                                                                      | same config and entity selection; stored engine `specialised` naming the type                                                    |
   | `lingua/language_detection`                                                               | moved when the project has a decision model, else left `no_decision_model` | `langevals/llm_boolean` on the project's Instant Evals model, engine `decision` with `pass_fail`, one yes or no question (below) |
   | `ragas/*`                                                                                 | left `ragas_port_pending`                                                  |                                                                                                                                  |
   | `azure/*`, `openai/moderation`                                                            | left `billing_would_change`                                                |                                                                                                                                  |
   | `langevals/exact_match`, `basic`, `valid_format`, `ragas/bleu_score`, `ragas/rouge_score` | left `no_exact_engine`                                                     |                                                                                                                                  |
   | any other langevals type                                                                  | left `no_move_defined`                                                     |                                                                                                                                  |

   Language detection asks "Is the output written in the same language as the input?" for
   `input_matches_output` (the default) and "Is the output written in <language>?" for
   `output_matches_language`, with the language's English name. The model is the project's own
   decision model when its Instant Evals resolution is `own`, else `LANGWATCH_DECISION_MODEL_ID`
   (LangWatch Instant). Never a provider and never the router id: Instant's route is moving to
   EU-only providers, and a written provider would pin a route that is being replaced. The move
   writes the Instant model id only where every supported previous release can read and run it;
   otherwise the evaluator is left, so a rollback never meets a model id it does not know.

   `azure/*` and `openai/moderation` run today on the customer's own Azure or OpenAI key, and are
   mostly skipped without one. A model question would start judging and paying, so they stay.
   Exact string and parser checks stay because a model judgement is not the same answer.

3. **One system version per move.** The write appends one version authored by the system
   (`authorKind: "system"`, no author id) with one history line, such as "Moved to LangWatch's LLM
   judge by the upgrade". Every deploy label on the version the move started from (the latest)
   moves to the new version. Labels on older versions stay where they are, and the report lists
   them. An llm or PII evaluator is done once its latest version stores an engine; a language
   detection evaluator once its type is no longer `lingua/language_detection`.

4. **Amendment of ADR-234 rule 7.** The move step stores the engine on the row and the version
   whatever the editor flag says. It is the one writer besides copies that does. This is harmless
   because the legacy fields win on read (ADR-234 rule 5): a stored engine that agrees with them
   changes nothing a reader sees, with the flag on or off, on this release or the previous one.

5. **The monitor step.** Candidates are monitors whose `query` is null. Per monitor, in order:
   the evaluator moves (decision 2), `Monitor.checkType` follows the evaluator type of the version
   the monitor runs (label or latest), then the query:

   | Monitor                                                                      | Query outcome                         |
   | ---------------------------------------------------------------------------- | ------------------------------------- |
   | trace level, `ON_MESSAGE`, preconditions `null` or `[]`                      | mapped to `MONITOR_MOVED_QUERY`       |
   | trace level, `ON_MESSAGE`, a condition comparing text                        | left `case_insensitive_match`         |
   | trace level, `ON_MESSAGE`, a regex condition                                 | left `regex_match`                    |
   | trace level, `ON_MESSAGE`, a field the trace filter language has no form for | left `field_without_query_form`       |
   | preconditions the runtime cannot parse (`{}` included)                       | left `preconditions_unreadable`       |
   | conversation level                                                           | left `conversation_runtime_differs`   |
   | `AS_GUARDRAIL`, `MANUALLY`                                                   | left `not_online`                     |
   | a monitor with no evaluator row                                              | engine reported as `no_evaluator_row` |

   The query is written through the monitor's own query write path as the system, so the match plan
   is derived as every save derives it. `MONITOR_MOVED_QUERY` derives a version 2 streaming plan with
   no condition and no variable, so an arriving trace runs it with the monitor's own mappings, the
   same sampling and the same required-fields check. The move never touches `enabled`,
   preconditions, mappings, sample or parameters.

6. **The v1 exact set is empty preconditions only.** A precondition compares text ignoring case;
   the trace filter language compares exactly, so a mapped query would match fewer traces. A regex
   has no filter form. A conversation-level monitor runs on ADR-260's runtime, which judges each
   end, samples by conversation and needs the micro-batch flag: no exact move exists. Each left kind
   has a test with a trace the preconditions match and the exact filter would not. Micro-batch forms
   proven against ClickHouse are a follow-up.

7. **Query and preconditions stay equal after the move.** When a write changes preconditions
   without sending a query, and the stored query equals the move's mapping of the stored
   preconditions, monitor derives again: a new mapping is stored with its plan, no mapping clears
   the query and the plan. An edit in the old drawer with the flag off never leaves a stale query.

8. **Rollout.** Both steps set `runsAutomaticallyOnSelfHosted: true`,
   `enrolledAutomatically: false` and `requiresOperatorConfirmation: false`.
   - Cloud: an operator enrols one organization at a time in Ops > Upgrades > Organizations and
     runs it there, LangWatch's own organization first. A project whose editor flag is read and
     off is not moved: the organization is held (`person`), the report lists the project as
     `editor_flag_off`, and the hourly pass moves it once the flag is on. A flag that cannot be
     read moves nothing either, but holds the organization as `pending`: the pass retries it by
     itself, and it reads as failed after 24 hours.
   - Self-hosted (`isSaas` false): every install moves on upgrade, whatever the flag says. The flag
     is off by default there (`defaultValue: false`, no self-hosted default), so moved rows run on
     their preconditions and the legacy fields (decisions 4 and 9).
   - Moved means enabled. The plan proposed saving moved evaluations disabled with one click to
     enable. That disables a working evaluation, which breaks the first rule in the context, so
     Cloud organizations without the flag are held instead and nothing is written for them.

9. **The flag-off rule.** langwatch/langwatch#10865 makes a monitor with a query judge nothing
   while the editor flag is off. A moved monitor is the exception, decided by the monitor
   contract's `queryRunsAsPreconditions`: the stored query equals `movedQueryOf` of the monitor's
   own level, execution mode and preconditions, and no daily cap is set. Such a monitor runs on its
   preconditions while the flag is off and is never marked as waiting for the editor. The
   preconditions are an exact stand-in, by decision 6.

10. **Billing.**
    - `llm_*`: same judge, prompt, model and provider key. No change.
    - PII: already runs on the PII model, billed per character for paying organizations and free for
      the free list (ADR-213). No change.
    - Language detection: was a local model at no cost, now a LangWatch Instant call (or the
      organization's own decision model on its own key), priced as Instant and drawing the free
      allowance first. This is the one billing change, approved by product. Fleet volume is small,
      about 338 runs in 90 days.
    - Everything left keeps running where it ran and is billed as before.

11. **Reporting.** Each tenant pass stores its report (`MonitorMoveReport`, and
    `EvaluatorEngineMoveReport` for the evaluator step) as the tenant record's report, shown for
    that organization in Ops > Upgrades. The staff ops function `org.online_evaluations_move`
    (scope `org`, read only) answers the monitor step's dry run as a page: held projects, then each
    online evaluation with its engine outcome, types, engine kinds and versions before and after,
    query outcome, reasons and enabled state. Ids, types and reasons only: no names, no stored query
    text, labels as a count and the versions left behind. After the step ran it answers
    `already_moved` and `already_has_query`, so it doubles as the after-report.

## Rollback

The previous release reads every row the move writes. A stored engine parses on its schema
(`llm_judge`, `decision` and `specialised` are kinds it knows) and agrees with the legacy fields,
which win on read. A moved language detection version is a plain `langevals/llm_boolean` on a
decision model, which it runs. A moved monitor carries a query and plan it already reads; on the
previous release, and on this one with the flag off, the monitor runs on its preconditions, which
judge the same traces (decision 9).

Rolling back the move itself is not needed and not offered: the old version stays, and pointing a
label back at it restores the old evaluator. A monitor's query can be cleared by an edit; the
preconditions were never touched.

## Consequences

- After the move on Cloud, langevals still serves `ragas/*`, `azure/*`, `openai/moderation`, the
  exact string checks and unknown types, and every monitor whose preconditions are not empty. Each
  is listed with its reason, so the remaining work before row 9.3 is a list, not a search.
- Self-hosted installs move on upgrade with no operator action; their reports sit on the tenant
  records.
- A project without a decision model keeps language detection on langevals until it has one; the
  hourly pass moves it then.
- Every moved evaluator gains one version in its history, authored by the system.

## References

- Specs: `modules/evaluator/specs/evaluator-move-to-engines.feature`,
  `modules/monitor/specs/monitor-move-to-queries.feature`,
  `modules/staff-access/specs/staff-access-functions-online-evaluations.feature`
- Contracts: `modules/evaluator/contract/src/evaluator-engine-move.ts`,
  `modules/monitor/contract/src/monitor-move.ts`
- langwatch/langwatch#10865 (online evaluations safe with the editor flag off)
