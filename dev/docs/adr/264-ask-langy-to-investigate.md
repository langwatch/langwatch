# ADR-264: Ask Langy to investigate is a follow-up action that files one finding per batch

**Date:** 2026-12-19

**Status:** Proposed, on hold until team Langy lands

**Waits on:** an unattended Langy turn on the team key ([ADR-232](232-team-langy.md) decision 15,
a project schedule's turn) and a feed every project member sees (insight ADR-006, the team feed).
Both are being built elsewhere. When they land:

- The investigation runs as the team, on the team key, not as the person who ticked the action.
  `ownerUserId` is dropped from the action's parameters, and the "goes to the person who ticked it"
  rule below no longer applies.
- Each finding is filed into the team feed, so every member sees it. The Results tab block lists
  the team's findings for the evaluation, not only the viewer's.
- The stopper counts a reaction from any member, not only the owner's.
- The rest (the action, its storage, batching, limits, the charge and the stopper threshold) stays
  as decided here.

**The contract the switch depends on** (agreed with the Langy team; names may still shift in
review):

- **Team turn.** `LangyApi.startUnattendedTurn({ projectId, conversationId?, visibility: "team",
actor: { kind: "team" }, text, idempotencyKey, context: { traceIds?, evaluationIds? },
costAttribution: { kind: "evaluation", monitorId }, source: { kind, ref } })` returns
  `{ turnId, conversationId }`. `costAttribution` replaces the fixed charge of decision 4 with the
  turn's own cost on the evaluation's budget.
- **Turn errors.** Typed refusals with stable codes and a retryable hint, replacing the
  `START_REFUSALS` mapping copied from the daily run.
- **Completion fact.** Carries `turnId`, `status`, `idempotencyKey` and `source`, so the
  investigation no longer blocks on `awaitTurnSettlement`.
- **Insights.** A team audience on `lw.insight.filed`. The source is
  `{ kind: 'evaluation_investigation', ref: { monitorId, idempotencyKey } }`, stamped server-side
  from the turn. Filing again with the same source renews the same insight instead of filing a
  twin.
- **Lookups.** `InsightApi.findBySource({ projectId, source })` and
  `InsightApi.getReactions({ projectId, insightIds | source })`, which return per member
  `openedAt`, `reactedAt`, `reaction` (kept, done, postponed), `actedAt` and `actionKind`. The
  stopper reads reactions from `getReactions`, and `findInvestigationFindings` and
  `markInsightOpened` in this ADR give way to them.
- **One idempotency key per batch window.** The `batchKey` of decision 3 (the trigger and the
  window start) is that key: a redelivered digest asks with the same key and starts no second turn.

**Builds on:** [ADR-232](232-team-langy.md) (unattended Langy turns),
[ADR-241](241-online-evaluation-daily-cap.md) (the evaluation's daily cap),
[ADR-258](258-silent-migration-of-trigger-conditions.md) (follow-up actions are trigger rows on a
statement), `modules/insight/adrs/004-daily-run.md` (how a Langy run files insights).

> One line: behind `release_online_evaluations_editor`, an online evaluation's follow-up action
> `ASK_LANGY` collects failing results for a window (15 minutes by default), starts one team Langy
> investigation over the whole batch, and Langy's finding lands in the team's Agent Feed. Limits
> per evaluation and per project, a charge on the evaluation's daily cap, and a stopper that pauses
> the action after N findings in a row (10 by default, 1 to 50) got no reaction.

## Context

The online evaluation editor offers follow-up actions (Send alert, Add to dataset, Add a label),
stored as `Trigger` rows with a LangWatchQL statement and `monitorId` (ADR-258). The old plan
parked "Ask Langy to investigate" until one Langy thread per subject existed
(langwatch/langwatch#9764). Langy can already run unattended as a person
(`LangyApi.startUnattendedTurn`), and insight already runs such turns and files their findings
(the daily run). That is enough to ship the action now.

The ask: a trigger next to Send alert, on the same conditions; failures batched and grouped by
evaluation so one Langy turn reads many traces; clear rate limits; a stopper when nobody reacts to
the findings; and the findings posted as a feed item in Insights.

## Decision

1. **The action.** `ASK_LANGY` joins `triggerActionSchema` as a notify-class action. Its
   parameters: `ownerUserId` (set by the server to the person who saved it), `maxPerDay` (1 to 20,
   default 3), `stopAfterIgnored` (1 to 50, default 10) and `findingsCountFrom` (epoch ms, set on
   create and on resume). It is offered only on a follow-up action with a statement, never on a
   legacy filter trigger, a report or a graph alert.

2. **Stored without a new enum value.** Prisma refuses to read a row whose enum value its client
   does not know, so a new `TriggerAction` value would break every trigger read of the project on
   the previous release. The row stores `action = SEND_EMAIL` with no recipients, the new nullable
   column `Trigger.actionKind = 'ASK_LANGY'`, and a match plan carrying `requires: ['ASK_LANGY']`.
   This release reads `actionKind ?? action`. The previous release reads the row (the enum value
   is one it knows), cannot read the plan (its plan schema is strict), and so matches nothing by it
   (`triggerMatchPathFor` answers `skip`); nothing is ever dispatched. A row whose `actionKind` this
   release does not know is left out of every read, so the column also carries later actions.
   The row also stores the custom email subject "Ask Langy to investigate": the previous release's
   follow-up block and statement drawer keep a row with a custom template as stored, so they never
   draw it as a ticked "Send alert" missing its recipients. If the previous release still rewrites
   the row, its plan comes back without `requires`, and this release then reads the row as the
   enum value that release saved, never as a half-converted Ask Langy action. Proved by
   `prisma.trigger.ask-langy-rollback.integration.test.ts` against frozen copies of the previous
   release's schemas, match path and follow-up parser.

3. **The batcher and grouper.** A follow-up trigger is already one evaluation. `ASK_LANGY` rides the
   notify settlement: matches wait for the trigger's cadence (`15min_digest` by default; 5 minutes
   and hourly are offered, `immediate` is refused) and one digest becomes one investigation. The
   digest hands at most 50 trace ids to Langy, with the count of the rest. A rate alert opening
   (a value statement) asks for one investigation over the alert's window, without trace ids.

4. **Limits, checked in this order before anything is spent.**
   - The stopper (decision 6).
   - `maxPerDay` investigations per evaluation per UTC day, then 20 per project per UTC day, each a
     fixed-window counter in Redis. A refused batch is dropped and counted, never queued for
     later: the next window carries the next failures.
   - A charge of 0.50 USD per investigation held on the evaluation's daily cap
     (`EvaluationApi.holdOnlineEvaluationSpend`). A capped evaluation asks for no investigation.
     Langy's real cost is not reported per turn, so the charge is a fixed estimate.

5. **Langy runs the investigation, insight files it; both are their owners' work.** Automation
   starts one team turn per batch window (`LangyApi.startUnattendedTurn`, the contract above) with
   the evaluation's name, the window, the failing-results statement and up to 50 trace ids as
   context, `costAttribution` on the evaluation, and the source
   `{ kind: 'evaluation_investigation', ref: { monitorId, idempotencyKey } }`. Langy files one
   finding to the team feed, stamped with that source; filing again with the same source renews
   it. An answer with no finding files nothing. A refusal the turn marks not retryable drops the
   batch. Automation adds no code to the langy or insight modules.

6. **The stopper.** Before each investigation, automation reads the action's findings with
   `InsightApi.findBySource` (filed after `findingsCountFrom`) and their reactions with
   `InsightApi.getReactions`. When the last `stopAfterIgnored` findings have no reaction from any
   member, the trigger is paused with `pausedReason = 'langy_findings_ignored'` and no
   investigation starts. A reaction is a member opening a finding, keeping, finishing or postponing
   it, or acting on it. Being listed in the feed is not a reaction. Resume turns the trigger on and
   moves `findingsCountFrom` to now, so older findings no longer count.

7. **Where the finding shows.** The finding is a card in the team feed. The evaluation's Results tab
   lists the latest findings for that evaluation by their source, each linking to its card. How a
   card links back to its evaluation is the insight owner's call.

8. **Flags.** The action is offered and dispatched only with `release_online_evaluations_editor` on,
   and offered only where `release_insights` is on for the project (the feed it posts to). With
   insights turned off later, the request is refused with `insights_not_enabled` and the batch is
   dropped.

## Rationale / Trade-offs

- **Automation owns the trigger, insight owns findings and reactions.** Automation batches,
  counts and pauses. Reactions, the source lookup and the team audience belong to the insight
  module and are being built there; this branch consumes them once they land and never adds its
  own reader events or insight columns. Automation gains dependencies on `LangyApi`, `InsightApi`
  and `EvaluationApi.holdOnlineEvaluationSpend`. The turn is asynchronous (the completion fact),
  so a slow turn holds no digest back.
- **The person who ticked it, not team Langy yet.** Team Langy is on main (ADR-232 phase 2,
  langwatch/langwatch#10515): team conversations, membership and a team key minted for a
  member's own chat turn. Two pieces this action would need are not built: an unattended turn on
  the team key (ADR-232 decision 15, a project schedule's turn) and a feed every member sees
  (insight ADR-006, Proposed). Until they land, the investigation runs as the person who ticked the
  action and files into their own feed (insight ADR-003). When both land, the owner becomes the
  team without changing the trigger: `ownerUserId` is the only field that moves.
- **A fixed charge over a measured one.** Reading the cost of the Langy trace after the turn would
  charge the real amount, but the turn's trace lands minutes later and the cap must be held
  before the turn starts.
- **SEND_EMAIL as the stored enum value.** Any known value would do, since the plan stops the
  previous release from matching. An email with no recipients is the one that sends nothing even
  if a future bug dispatched it. The previous release lists the row as an email automation with no
  recipients during a rollback.

## Consequences

- New Postgres column: `Trigger.actionKind`. No new enum value, no new trace column.
- New contract operation: `EvaluationApi.holdOnlineEvaluationSpend`. The Langy and insight
  operations are their owners' (the contract above).
- A batch-level result trigger (langwatch/langwatch#10721) gets the action by the same notify path
  once it lands.

## What is built and what is left

Built: the action in the contract, its parameters and limits, the stored shape and its rollback
proof, `holdOnlineEvaluationSpend`, and the action's settings in the authoring registry. Left, once
team Langy lands: the save rules, the dispatch (batch, limits, charge, stopper, team turn), resume,
the follow-up block and Automations page copy, REST, MCP, the CLI and docs, and the batch-level
result condition. Scenarios not yet built are tagged `@unimplemented`.

## References

- Spec: `modules/automation/specs/trigger-ask-langy.feature`.
- Plan: online evaluations makeover, parked row A9.
