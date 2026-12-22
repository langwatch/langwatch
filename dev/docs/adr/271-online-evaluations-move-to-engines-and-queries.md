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
> gives every online evaluation the every-trace query (trace level) or the conversation statement
> with a quiet end (conversation level), and the runtime still checks the stored preconditions after
> the query matches. What has no exact move is left, with a reason in the report. Nothing is
> disabled, nothing is re-judged, and only language detection changes how it is billed.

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

   | Type                                                                                      | Outcome                                                                       | Written version                                                                                                                  |
   | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
   | `langevals/llm_boolean`, `llm_score`, `llm_category`                                      | moved                                                                         | same config; stored engine from `deriveEvaluatorEngine` (`llm_judge`, or `decision` when `settings.model` is a decision model)   |
   | `presidio/pii_detection`                                                                  | moved when PII model access is `available`, else left `pii_model_unavailable` | same config and entity selection; stored engine `specialised` naming the type                                                    |
   | `lingua/language_detection`                                                               | moved when Instant can run it, else left `instant_unavailable`; see below     | `langevals/llm_boolean` on the project's Instant Evals model, engine `decision` with `pass_fail`, one yes or no question (below) |
   | `ragas/*`                                                                                 | left `ragas_port_pending`                                                     |                                                                                                                                  |
   | `azure/*`, `openai/moderation`                                                            | left `billing_would_change`                                                   |                                                                                                                                  |
   | `langevals/exact_match`, `basic`, `valid_format`, `ragas/bleu_score`, `ragas/rouge_score` | left `no_exact_engine`                                                        |                                                                                                                                  |
   | any other langevals type                                                                  | left `no_move_defined`                                                        |                                                                                                                                  |

   Language detection asks "Is the output written in the same language as the input?" for
   `input_matches_output` (the default) and "Is the output written in <language>?" for
   `output_matches_language`, with the language's English name. The model is the project's own
   decision model when its Instant Evals resolution is `own`, else `LANGWATCH_DECISION_MODEL_ID`
   (LangWatch Instant). Never a provider and never the router id: Instant's route is moving to
   EU-only providers, and a written provider would pin a route that is being replaced. The move
   writes the Instant model id only where every supported previous release can read and run it;
   otherwise the evaluator is left, so a rollback never meets a model id it does not know.

   Language detection is left `instant_unavailable` when the project lists no decision model, its
   own decision model is unavailable, or Instant is not configured
   (`InstantEvalJudgeApi.isClassifierConfigured`). It is left `previous_release_cannot_read` unless
   the rollback target reads `langwatch/instant-preview` (3.29.0 or later, langwatch/langwatch#9782).
   The rollback target is the highest release in this install's upgrade ledger below the installed
   one, never the installed one; with none below, or an unreadable ledger, it is the oldest
   supported release (3.18.1). Cloud always moves.
   PII moves only when `DataPrivacyApi.getPiiEvaluationAccess` (the picker's check: Enterprise
   licence and PII model configured) answers `available`; `unknown` holds the organization
   `pending`. Leaving an evaluator `pii_model_unavailable`, `instant_unavailable` or
   `previous_release_cannot_read` is an automatic wait; decision 12 says how it ends.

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

   | Monitor                                                                                   | Query outcome                                      |
   | ----------------------------------------------------------------------------------------- | -------------------------------------------------- |
   | trace level, `ON_MESSAGE`, readable preconditions (`null`, `[]` or rules)                 | mapped to `MONITOR_MOVED_QUERY`                    |
   | conversation level, `ON_MESSAGE`, readable preconditions, idle timeout of N minutes       | mapped to `MONITOR_MOVED_CONVERSATION_QUERY`       |
   | conversation level with a `null` or `0` idle timeout                                      | left `conversation_idle_timeout_missing`           |
   | conversation level, idle timeout not whole minutes or over 7 days                         | left `conversation_idle_timeout_unsupported`       |
   | preconditions the runtime cannot parse (`{}` included)                                    | left `preconditions_unreadable`                    |
   | a daily cap, end rule or schedule already stored; an evaluator that runs the query engine | left `query_settings_present`, `runs_query_engine` |
   | `AS_GUARDRAIL`, `MANUALLY`                                                                | left `not_online`                                  |
   | a monitor with no evaluator row                                                           | engine reported as `no_evaluator_row`              |

   `MONITOR_MOVED_QUERY` is `SELECT TraceId FROM traces`: a version 2 streaming plan with no
   condition and no variable. `MONITOR_MOVED_CONVERSATION_QUERY` is
   `SELECT TraceId, ConversationId FROM conversations` with the end rule
   `{ onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: threadIdleTimeout / 60 }`: a
   `conversation_end` plan with no condition and no variable. Both keep the monitor's own mappings.
   The query, end rule and plan are written through the monitor's own query write path as the
   system. The move never touches `enabled`, preconditions, idle timeout, mappings, sample or
   parameters.

6. **The preconditions stay, and the runtime checks them after the query matches.** After a
   trace-level match (streaming, or a micro-batch match with variables) and after a matched
   conversation end, the evaluation runtime calls the same `EvaluationPreconditionService.areMet` on
   the same command data and spans the old path reads: the trace itself, or the conversation's end
   trace. A refused trace drops with "Preconditions not met", recorded as the old path records it.
   Batch items carry no trace fields and are never checked, and the editor says so on a batch.
   A new evaluation from the editor writes `[]` and an edit writes back the conditions it kept or
   edited, so only a query with empty preconditions is judged by its plan alone. Since the trace-level query matches every
   trace, a moved trace-level monitor decides every trace as before, with the flag on or off, at
   any sample. A moved conversation-level monitor decides each end as the thread path did at a
   sample of 1; the remaining differences are reported as notes on the moved item:
   - `conversation_sample_subset` (sample below 1): the conversation path samples by conversation
     id, the thread path by the last trace's id, so a different subset is judged.
   - `conversation_late_end`: an end whose trace reaches ClickHouse after 3 micro-batch ticks is
     lost; the thread path judged it from the command.
   - `conversation_end_by_time`: the end fires at the latest trace by `OccurredAt`, not the last
     one sent.

   A conversation with a `null` or `0` idle timeout stays: the thread path judges every trace of it.
   With the editor flag off, a moved conversation-level monitor takes the thread path, sampled by
   trace id, exactly as before. A quiet end the micro-batch matched before the flag turned off (or
   the query was cleared) was the thread command, so it goes back to the thread path and is judged
   on its preconditions; an end the end attribute marked is dropped, as its thread command still runs.

7. **The query stays the move's mapping after the move.** When a write without a query changes
   the level, execution mode, preconditions or idle timeout, and the stored query and end rule are
   the move's mapping before the write but not after it, the query, its end rule and its plan are
   cleared, and the idle timeout stays as written. An edit in the old drawer with the flag off never
   leaves a stale query or quiet end.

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
   contract's `queryRunsAsPreconditions`: the stored query and end rule equal `movedQueryOf` of
   the monitor's own level, execution mode, preconditions and idle timeout, and no daily cap or
   schedule is set. Such a monitor runs on its preconditions while the flag is off and is never
   marked as waiting for the editor. The preconditions are an exact stand-in, by decision 6.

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
    text, labels as a count and the versions left behind, and the
    notes of decision 6. After the step ran it answers
    `already_moved` and `already_has_query`, so it doubles as the after-report.

12. **Automatic waits finish the organization; a later pass re-checks them.** An evaluator that
    waits on a licence, a model or a release needs nobody to act. Both steps declare
    `migratedIsSteady`, so an organization whose only open items are such waits ends `migrated`
    with no held reason: the step settles, Ops never counts it as held or failed, and the upgrade
    status does not read as still waiting. Each evaluation left and its reason stay in the report,
    and the evaluator keeps running on its current engine.
    - The framework keeps an explicit `heldReason` on a steady step, so `person` is kept for a
      Cloud project whose editor flag is off, and `pending` for a flag or PII access that cannot
      be read (failed after 24 hours). "Held for a person" means only the Cloud flag.
    - A steady step's `migrated` tenant wakes the worker's hourly re-drive, so the next pass after
      the condition clears (a licence added, the next upgrade) moves the evaluator. The cost: an
      install with any steady tenant runs one pass an hour, which `identity:secret-heal` now does
      as well.

## Rollback

The previous release reads every row the move writes. A stored engine parses on its schema
(`llm_judge`, `decision` and `specialised` are kinds it knows) and agrees with the legacy fields,
which win on read. A moved language detection version is a plain `langevals/llm_boolean` on a
decision model, which it runs. A moved monitor carries a query, plan and end rule it already
reads; on the previous release, and on this one with the flag off, the monitor runs on its
preconditions, which judge the same traces (decision 9). The previous release does not check
preconditions after a query matches (decision 6), so with the flag on it judges every trace, or
every conversation end, of a moved monitor whose preconditions are not empty. A rollback on Cloud
turns the editor flag off for moved organizations first. A self-hosted rollback (Helm or Compose)
removes any enabled targeting rules on `release_online_evaluations_editor` and turns it off for all
projects first, as the self-hosting upgrade page says, with the flag removed from `FEATURE_FLAG_FORCE_ENABLE` and
`RELEASE_ONLINE_EVALUATIONS_EDITOR=0` set on the app and the workers, the rolled-back deployment
included, since an environment override wins over Ops. `helm rollback` restores the old
revision's environment, so when that revision forces the flag on the page says to `helm upgrade`
to its chart version without the override instead; Compose edits the env file the same way. The
upgrade framework has no per-step rollback note, so the docs carry it.

Rolling back the move itself is not needed and not offered. Every moved evaluator stays readable
on the release the install can roll back to, and its labels stay on the moved version. A judge or
PII move keeps the evaluator's type and config and adds only the engine column and a system
version: releases before 3.23.0 read the row's config, 3.23.0 to 3.35 read versions and labels
(langwatch/langwatch#9124) and ignore the engine column, and 3.36.0 onwards parse every engine
kind the move writes (langwatch/langwatch#10538). Only language detection changes its type and
model, and it moves only when the rollback target reads `langwatch/instant-preview` (decision 2).
A monitor's query can be cleared by an edit; the preconditions were never touched.

Two rules bound a rollback, and the self-hosting upgrade page states both: rollback is supported
only to the release the install upgraded from, and with moved language detection evaluators only
to 3.29.0 or later. The serving gate admits any image whose own blocking steps are done, so an
operator can still start an older image; a restore task for that case would only serve rollbacks
outside the supported window.

## Consequences

- After the move on Cloud, langevals still serves `ragas/*`, `azure/*`, `openai/moderation`, the
  exact string checks and unknown types. Each evaluator and monitor left is listed with its reason,
  so the remaining work before row 9.3 is a list, not a search.
- Preconditions stay a second filter behind every moved query. The editor's "Only when" block shows
  them; removing them is a later decision.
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
