# ADR-274: Online evaluations move to LangWatch engines and trace queries by two tenant steps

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
> the query matches on the rows it marks. What has no exact move is left, with a reason in the
> report. Nothing is switched on or off, PII detection included (decision 13), nothing is re-judged,
> and nothing changes how it is billed.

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
   reports what a pass would do. Neither step sends an evaluation command. Both move live projects
   only: an archived project runs nothing, and its models and scope cannot be read.

2. **The evaluator step.** Candidates are non-archived evaluators of `type: "evaluator"` whose
   config names a langevals-run type, or language detection. Native, code, workflow,
   `langwatch/query` and topic clustering evaluators are not candidates and are not reported.

   | Type                                                 | Outcome                                                                                                                                    | Written version                                                                                                                |
   | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
   | `langevals/llm_boolean`, `llm_score`, `llm_category` | moved                                                                                                                                      | same config; stored engine from `deriveEvaluatorEngine` (`llm_judge`, or `decision` when `settings.model` is a decision model) |
   | `presidio/pii_detection`                             | moved when PII model access is `available`, else left `pii_model_unavailable`                                                              | same config and entity selection; stored engine `specialised` naming the type                                                  |
   | `ragas/*` that ask a model                           | not candidates: they keep their type, and every run is answered by the LangWatch judge                                                     |                                                                                                                                |
   | `azure/*`, `openai/moderation`                       | moved to a judge where the check had its keys, else left `never_judged` ([ADR-288](./288-the-remaining-langevals-checks-become-judges.md)) |                                                                                                                                |
   | `langevals/exact_match`, `basic`, `valid_format`     | left `no_exact_engine`                                                                                                                     |                                                                                                                                |
   | `ragas/bleu_score`, `ragas/rouge_score`              | moved like language detection, below                                                                                                       | `langevals/llm_boolean` that asks whether the output says the same as the expected output                                      |
   | any other langevals type                             | left `no_move_defined`                                                                                                                     |                                                                                                                                |

   PII moves only when `DataPrivacyApi.getPiiEvaluationAccess` (the picker's check: Enterprise
   licence and PII model configured) answers `available`. A read that fails or answers `unknown`
   leaves it `pii_access_unreadable` and holds the organization `pending` in both steps. Leaving an
   evaluator `pii_model_unavailable` is an automatic wait; decision 12 says how it ends.

   `lingua/language_detection` moves to `langevals/llm_boolean` with the question its settings ask, on
   the `decision` engine, or on `llm_judge` where a self-hosted project has no decision model. With no
   model at all, or on the hosted product only a provider's cheapest model, it is left
   `judge_model_unavailable`, an automatic wait. When only its online
   evaluations say which language, the evaluator step leaves it `settings_on_monitor` and the monitor
   step moves it. Organizations that finished these steps before get it from `monitor:move-retired-evaluators` ([ADR-286](./286-language-detection-asks-a-decision-model.md)).

   `azure/*` and `openai/moderation` run today on the customer's own Azure or OpenAI key, and are
   mostly skipped without one. A model question would start judging and paying, so they stay.
   Exact string and parser checks stay because a model judgement is not the same answer.

3. **One system version per move.** The write appends one version authored by the system
   (`authorKind: "system"`, no author id) with one history line, such as "Moved to LangWatch's LLM
   judge by the upgrade". Every deploy label on the version the move started from (the latest)
   moves to the new version. Labels on older versions stay where they are, and the report lists
   them. An evaluator is done once its latest version stores its engine.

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
   system. The move never touches `enabled`, preconditions,
   idle timeout, mappings, sample or parameters.

6. **The preconditions stay, and the runtime checks them after the query matches on a marked
   row.** `Monitor.preconditionsAfterQuery` marks the rows whose preconditions still decide after a
   match: the move sets it with the query, a create sets it, and so do an update, a patch that
   names the preconditions and a write that gives a monitor without a query its first one. An older query row (a patch added a query beside its preconditions)
   stays unmarked until such a write, and keeps a match deciding alone (ADR-239) at every moment,
   before and after its tenant's step. On a marked row, after a trace-level match (streaming, or a micro-batch match with variables) and after a matched
   conversation end, the evaluation runtime calls the same `EvaluationPreconditionService.areMet` on
   the same command data and spans the old path reads: the trace itself, or the conversation's end
   trace. A refused trace drops with "Preconditions not met", recorded as the old path records it.
   Batch items carry no trace fields and are never checked, and the editor says so on a batch.
   A new evaluation from the editor writes `[]` and an edit writes back the conditions it kept or
   edited, so only a query with empty preconditions, or an unmarked older one, is judged by its plan
   alone. Since the trace-level query matches every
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

   A write that leaves a monitor with a query other than the move's mapping of its own
   preconditions also stores `traces.error is query_only` among them (`QUERY_ONLY_PRECONDITION`).
   `traces.error` reads only `true` or `false` on every release from 3.18.1, so the old path, on an
   older release or on this one with the flag off, judges nothing for that monitor instead of every
   trace its empty preconditions would pass. A query match drops it before the preconditions are
   checked, and each write stores it again or drops it with the query. The editor, REST, the CLI
   and the LangWatchQL `monitors` view leave it out; the staff function that reports an online
   evaluation's configuration names its field and rule. The mark can go in the first release that
   no longer supports a rollback to one that judges on preconditions alone, and not before the
   editor flag is removed. Removing it takes a background data step that deletes the condition from
   every stored row, after old writers are gone: code that stopped ignoring the mark while rows
   still held it would judge nothing for them.
   The move gives the same mark to rows the editor saved before this write rule, with their own
   query and empty preconditions, and reports each as `query_only_marked`. A row from before the
   rule with its own query and stored preconditions keeps them, and with the flag off runs on
   those alone.

   With the editor flag off, a moved conversation-level monitor takes the thread path, sampled by
   trace id, exactly as before. A quiet end the micro-batch matched before the flag turned off (or
   the query was cleared) was the thread command, so it goes back to the thread path and is judged
   on its preconditions; an end the end attribute marked is dropped, as its thread command still runs.
   A quiet end already queued when its owner clears the query is removed with the monitor's queue.
   One already queued when the flag turns off stays until the queue expires (24 hours after its
   last write) and is judged if the flag returns first. When the full queue refuses a quiet end,
   the debounced thread command judges it itself on that path; a per-trace end check is dropped,
   as before. For an evaluation that stores the query-only precondition, the thread path cannot
   judge the end, so it is dropped without claiming it, and a later end check can still judge it.

7. **The query stays the move's mapping after the move.** When a write without a query changes
   the level, execution mode, preconditions or idle timeout, and the stored query and end rule are
   the move's mapping before the write but not after it, the query, its end rule and its plan are
   cleared, and the idle timeout stays as written. An edit in the old drawer with the flag off never
   leaves a stale query or quiet end.

8. **Rollout.** Both steps and `monitor:move-retired-evaluators` set `runsAutomaticallyOnSelfHosted: true`,
   `enrolledAutomatically: true` and `requiresOperatorConfirmation: false`, and
   `release_online_evaluations_editor` is on by default from the same release.
   - Cloud: the first release of the steps enrolled one organization at a time, run by an operator
     in Ops > Upgrades > Organizations, LangWatch's own organization first. From the next release
     every organization moves by itself. A project whose editor flag a targeting rule turned
     off is not moved: the organization is held (`person`), the report lists the project as
     `editor_flag_off`, and the hourly pass moves it once the flag is on. A flag that cannot be
     read moves nothing either, but holds the organization as `pending`: the pass retries it by
     itself, and it reads as failed after 24 hours. A held project still gets the query-only mark
     of decision 6, which only the old path reads.
   - Self-hosted (`isSaas` false): every install moves on upgrade, whatever the flag says. The flag
     is on by default there too. With `RELEASE_ONLINE_EVALUATIONS_EDITOR=0`, moved rows run on
     their preconditions and the legacy fields (decisions 4 and 9).
   - The monitor step declares `needsOldWritersGone`, so it starts once every live process ships
     it. A release too old to announce itself counts as running for 30 minutes after the upgrade.
     Until then "Run for organization" is refused with that reason, the worker asks every
     minute and runs a pass once it is gone, and evaluations not moved yet run on their preconditions and take edits, which the move reads.
     Beside a moved row, an older process would do three things wrong. With the editor flag on it
     judges after a match without checking the kept conditions. With the flag off there and on
     here, it judges a conversation end on the thread path without claiming it, so the micro-batch
     judges that end again. And an edit of the level or idle timeout made on it leaves the moved
     query in place (decision 7), which no later pass repairs once the organization is finalized.
   - An organization with no project has nothing to hold, so each step finishes for it. Its first
     project, or one created after a report that does not count projects yet, opens the step again
     (`reopensForNewProject`). Only live projects count, the ones the steps list. On Cloud, evaluations made with the flag off are then held, and moved
     once it is on. A self-hosted server with the flag off moves only what exists at that pass.
   - The evaluator step waits in the same way. An older process runs a moved judge on its legacy
     fields (decision 4), but it leaves out the expected output of a BLEU or ROUGE check that
     became a judge, and it can save a retired id again after the pass.
   - Moved means enabled. The plan proposed saving moved evaluations disabled with one click to
     enable. That disables a working evaluation, which breaks the first rule in the context, so
     Cloud projects with the flag turned off are held instead: no evaluator moves and no query is
     written for them.

9. **The flag-off rule.** langwatch/langwatch#10865 makes a monitor with a query judge nothing
   while the editor flag is off. A moved monitor is the exception, decided by the monitor
   contract's `queryRunsAsPreconditions`: the stored query and end rule equal `movedQueryOf` of
   the monitor's own level, execution mode, preconditions and idle timeout, and no daily cap or
   schedule is set. Such a monitor runs on its preconditions while the flag is off and is never
   marked as waiting for the editor. The preconditions are an exact stand-in, by decision 6.

10. **Billing.**
    - `llm_*`: same judge, prompt, model and provider key. No change.
    - PII: already runs on the PII model, billed per character for paying organizations and free for
      the free list (ADR-213). The price is the same, and the move switches none on or off
      (decision 13).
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
    waits on a licence or a model needs nobody to act. Both steps declare
    `migratedIsSteady`, so an organization whose only open items are such waits ends `migrated`
    with no held reason: the step settles, Ops never counts it as held or failed, and the upgrade
    status does not read as still waiting. Each evaluation left and its reason stay in the report,
    and the evaluator keeps running on its current engine.
    - The framework keeps an explicit `heldReason` on a steady step, so `person` is kept for a
      Cloud project whose editor flag is off, and `pending` for a flag or PII access that cannot
      be read (`pii_access_unreadable`, failed after 24 hours). "Held for a person" means only the Cloud flag.
    - A steady step's `migrated` tenant wakes the worker's hourly re-drive, so the next pass after
      the condition clears (a licence or a PII model added) moves the evaluator. The cost: an
      install with any steady tenant runs one pass an hour, which `identity:secret-heal` now does
      as well.

13. **PII detection stays on or off as it was.** The move changes nothing about it, whatever the plan,
    the accepted price, the licence or the model. Who pays for a check is decided on every run, so
    one the move leaves on costs LangWatch what it cost before.
    What it could not do before is judge stored traces: an evaluation without a query has no
    backfill. So a backfill of PII detection is refused with `pii_price_not_accepted` until its price
    is accepted, unless its checks are free or licensed (ADR-277).
    A write that turns PII detection on, creating one that is on included, asks
    `DataPrivacyApi.getPiiEvaluationAccess`, is refused with
    `pii_model_plan_required` without the paid plan or the licence, then asks `getPiiCheckTerms` and is refused with `pii_checks_price_admin_only` until an organization admin
    accepted the price, whether a person or an API key writes it. The app accepts the price with
    `acceptPiiChecksPrice` before it writes. Saving one whose PII detection is already on, a rename for
    example, asks neither and keeps it on. `Monitor.piiEnabledAt` and
    `Monitor.piiPriceConfirmedAt` are no longer read or written.
    See `modules/monitor/specs/monitor-pii-switched-on.feature`.

## Rollback

The previous release reads every row the move writes. A stored engine parses on its schema
(`llm_judge`, `decision` and `specialised` are kinds it knows) and agrees with the legacy fields,
which win on read. A moved monitor carries a query, plan and end rule it already
reads; on the previous release, and on this one with the flag off, the monitor runs on its
preconditions, which judge the same traces (decision 9). The previous release does not check
preconditions after a query matches (decision 6) and never reads the mark, so with the flag on it
judges every trace, or every conversation end, of a moved monitor whose preconditions are not
empty. An evaluation carrying the query-only mark judges nothing on that path; an older row with
its own query and stored preconditions runs on those (decision 6). A rollback on Cloud turns the
editor flag off for moved organizations first. A self-hosted rollback is a `helm upgrade` to the
previous chart version, never `helm rollback`, with no newer `images.*.tag` left in the values and
`RELEASE_ONLINE_EVALUATIONS_EDITOR=0` in the app's and the workers' `extraEnvs`; Compose pins the
previous image tags with the same variable in its env file. The override wins over Ops, force-enable
and anything `extraEnvFrom` loads. The operator checks the pods with `printenv`, and removes the
override (or sets `1`) on the next upgrade. The upgrade framework has no per-step rollback note,
so the self-hosting upgrade page carries it.

Rolling back the move itself is not needed and not offered. A judge or PII move keeps the
evaluator's type and config and adds only the engine column and a system version: releases before
3.23.0 read the row's config, 3.23.0 to 3.35 read versions and labels (langwatch/langwatch#9124)
and ignore the engine column, and 3.36.0 onwards parse every engine kind the move writes
(langwatch/langwatch#10538). So every supported release runs a moved evaluator as before, whichever
version a label points at. A monitor's query can be cleared by an edit; the preconditions were
never touched.

## Consequences

- After the move, no evaluator runs on langevals
  ([ADR-292](./292-no-evaluator-falls-back-to-langevals.md)). Each evaluator and monitor left is listed with its reason,
  so the remaining work before row 9.3 is a list, not a search.
- Preconditions stay a second filter behind every moved query. The editor's "Only when" block shows
  them; removing them is a later decision.
- Self-hosted installs move on upgrade with no operator action; their reports sit on the tenant
  records.
- Every moved evaluator gains one version in its history, authored by the system.
- The moved statements select ids only and are LangWatch's own text, so a Data privacy rule stops
  neither the move nor their runs. One that is refused all the same holds its own monitor
  (`statement_refused`) and no other project of the organization.

## References

- Specs: `modules/evaluator/specs/evaluator-move-to-engines.feature`,
  `modules/monitor/specs/monitor-move-to-queries.feature`,
  `modules/staff-access/specs/staff-access-functions-online-evaluations-move.feature`
- Contracts: `modules/evaluator/contract/src/evaluator-engine-move.ts`,
  `modules/monitor/contract/src/monitor-move.ts`
- langwatch/langwatch#10865 (online evaluations safe with the editor flag off)
