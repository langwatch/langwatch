# ADR-006: One team feed per scope, and a personal feed for personal schedules

**Date:** 2026-12-11

**Status:** Accepted 2026-12-19 (owner request, team channel, 19 Dec 2026), with decisions 11 to
15 added. Decisions marked Assumed or Proposed below still wait for their own sign-off.
Supersedes [ADR-003](./003-personal-insights.md), and with it the personal-only ruling of
2026-10-10, for team items only: personal insights and existing insights stay as they are. Amends
[ADR-005](./005-life-of-an-insight.md).

**Behavioural contract:** [Team feed](../../../specs/langy/team-feed.feature),
[Insights team feed](../specs/insight-team-feed.feature), and the rule "A project schedule files
to the team feed" in [Insights inbox](../specs/insight-inbox.feature).

## Context

ADR-003 made an insight one person's: the Langy that made it was that person's, so only they read
it. Team Langy ([ADR-232](../../../dev/docs/adr/232-team-langy.md)) changes whose Langy it is. A
scope (an LLM Ops, gateway or governance project) has one Langy, its schedules belong to the
project, and each schedule posts into one team conversation
([ADR-004](./004-daily-run.md), amended 2026-12-11). A finding from such a run is for the team,
not for the person who happened to turn the schedule on. Personal schedules stay, in a personal
project (where coding agents live) and on a dashboard above Project scope, and their findings are
still one person's (decision 2). An Only me dashboard's schedule is personal too if ADR-232
decision 15's Proposed Only me case is signed off.

ADR-005 (Proposed) describes the life of an insight, from found to retired, for a person's inbox.
Its rules about what an insight is hold for a team feed too; who reads it changes.

## Decision

1. **One team feed per scope.** An insight filed by a project schedule belongs to the scope and
   names no owner. Every project member who may read insights (`analytics:view`, as today) reads
   the same feed, in the list and by id. That includes lite members, who hold `analytics:view`
   (`modules/authz/contract/src/roles.ts`) but never see team conversations (ADR-232, decision
   11): they read a card whose conversation they cannot open. Whether they should is open
   (question 2).
2. **The personal feed stays, for personal schedules.** A personal schedule (in a personal
   project, where coding agents live, or on a dashboard above Project scope; an Only me
   dashboard's schedule is Proposed, ADR-232 decision 15) files into its person's personal feed,
   and ADR-003's rules hold there: only the owner reads and acts, and another person's insight
   answers as an unknown one. An insight saved by hand from a chat stays its saver's. Saved from
   a team conversation, it keeps team content with one person after they lose membership: an
   open risk recorded under ADR-232 decision 7, with a Proposed limit.
3. **Existing insights stay personal** (Assumed). Nothing is moved: an insight filed before project
   schedules keeps its owner, and only its owner reads it.
4. **Seen, done and kept stay per reader** (Assumed). One person marking a team insight done does
   not move it for the rest of the team. `InsightReaderProjection` already holds one row per
   reader for this (ADR-003, consequences).
5. **A feed card asks one question and carries Langy's buttons.** A team insight shows one
   summary line, the buttons Langy wrote for it, and Comment, which is always there. Pressing a
   button or sending a comment posts into the schedule's team conversation as the person who
   pressed it, and Langy carries on there (how, and until when the buttons are disabled:
   decision 13). A team turn files its buttons with the insight, checked as a run's are, but
   one bad button refuses the whole filing with `validation_error`, naming each bad button and
   the rule it breaks: the turn is live, so Langy fixes them and files again, where a run, which
   nobody is waiting on, drops the bad button alone. An insight marked good carries no button.
   While `release_insight_actions` is off the buttons are still checked but, as in a run, a
   filing stores none and a renewal keeps the stored ones.
6. **Only team members press.** A project member who is not a team member of the scope
   (ADR-232, decision 6) sees the card with its buttons and Comment disabled, and a "Read-only
   access" tooltip. That tooltip is the only explaining copy.
7. **A schedule on a dashboard follows the dashboard's scope.** The rules live in ADR-232,
   decisions 15 and 16 (and ADR-004, amendment 2026-12-11). For the feed: a Project board's
   schedule files to the team feed, a schedule on a board above Project scope is personal and
   files to its person's personal feed (an Only me board's schedule is Proposed, ADR-232
   decision 15), and a project schedule whose board moves higher or to Only me stops and files
   nothing more to the team feed.
8. **A run that finds nothing says so** (Assumed). It posts that nothing was filed into its
   schedule's conversation and leaves the feed unchanged.
9. **A press whose conversation is gone starts a new one** (Assumed). When a project schedule's
   team conversation was archived, a press on one of its insights gives the schedule a new team
   conversation, and the press is posted there.
10. **Proposed: every `analytics:view` holder reads what a team-key read found.** A project
    schedule's run reads on the team key, which holds more than `analytics:view` (traces, cost,
    evaluations and prompts among them). So any reader with `analytics:view` who lacks one of
    the key's read permissions, a lite member or a custom role for example, reads a card built
    from data they could not open themselves. It waits for the product owner's sign-off. The
    case for it:
    - a team card points at a widget of a Project board (ADR-002), and every reader with
      `analytics:view` can open that board.
    - its evidence is replayed through the LangWatchQL door as the reader (ADR-002), so a reader
      without, for example, `cost:view` sees the refusal and no number in the evidence.
    - **Open risk: the residue is the whole finding, not one line.** Only the evidence is
      replayed as the reader. A run's finding has a title of up to 120 characters and a body of
      up to 4,000 (ADR-004), every reader reads both in the list and by id (decision 1), and
      Copy puts the body on the clipboard "with its numbers as Langy wrote them"
      (`insight-inbox.feature`, "Copying an insight"). So a reader reads, and can copy,
      team-key numbers and prose drawn from traces they could not open, and the body is where
      text planted in a trace lands. The button labels are residue too. Closing it would mean
      gating the feed on team membership, which would hide cards from the readers decision 6
      shows them to, or gating the body on the permissions of the data it was built from
      (question 5).
11. **A team insight is marked by its audience, not by a missing owner.** `lw.insight.filed`
    gains an additive `audience: "person" | "team"`, default `"person"`, and `InsightProjection`
    holds it in a column with the same default. A null `ownerUserId` cannot be the mark: it
    already means "its filer's" for an event stored before owners (`ownedBy` in
    `prisma.insight.repository.ts`). A team row's `ownerUserId` is null and is never read. An
    event without the field, and every personal filing, reads as `"person"`, so nothing filed
    before moves (decision 3).
12. **Any team Langy turn may file a team insight.** A turn running as the team (visibility
    `"team"` on the scope's key, ADR-232 decision 8) files with audience team, whether a
    schedule's run started it or not. The audience comes from the filing turn, never from the
    tool's arguments. A person's filing, saved from a chat or sent through the filing route, is
    unchanged: personal, owned by that person, and taking `analytics:view`.
13. **A press or a comment posts as the person, and the team turn answers.** Insight posts the
    press or comment with `LangyApi.postAsMember` as the pressing person into the schedule's team
    conversation (queued while Langy is busy), and the team turn answers there. Until the
    team-actor turn lands in Langy, a team card's buttons and Comment are shown disabled. Ask
    Langy to investigate, like Chat about it, is not a press: it opens a private draft in the
    clicker's own Langy panel and posts nothing to the team conversation. Who sees and who acts is
    decisions 1 and 6:
    one team feed per project for every `analytics:view` holder, buttons only for team members
    (ADR-232 decision 6), and "Read-only access" on disabled buttons for everyone else.
14. **Reactions are read per member.** For each member and team insight: opened (`seenAt`),
    reacted (kept, done or postponed, and when) and acted. Acted is a new event
    `lw.insight.acted { insightId, userId, actionId | null, kind: "action" | "comment", clickId }`,
    from a new command `lw.insight.act`, one per press or comment (`actionId` null for a comment).
    It is keyed by its click, as Langy's receipt of the post is, so a retried click records once.
    The read is exposed as:
    - `InsightApi.getReactions`, in-process: the primary read, for the Online Evaluators
      investigation stopper, which pauses after 10 findings in a row with no reaction;
    - tRPC `insights.getReactions({ projectId, insightIds })`;
    - REST `GET /api/insights/:insightId/reactions`, behind `analytics:view`. Unlike the inbox
      routes (`readerOf` in `insight.rest.ts`) it accepts a project or team key that stands for
      no person: the caller asks about the team, not for its own inbox;
    - MCP tool `platform_get_insight_reactions`, answering as the REST read.

    The in-process and tRPC reads take an optional source filter (decision 15); REST and MCP do
    not. The read covers team insights of the asked project only: a personal insight, or an
    insight of another project, answers as not found (REST, MCP) or is left out (lists), so no
    person's own insight is told to the team.

15. **A team insight carries the source of the turn that filed it.** `lw.insight.filed` gains an
    optional `turnSource: { kind, ref }`, `ref` a string-to-string map (Langy's shape), and
    `InsightProjection` holds it. It is not called `source`, which already holds the chat answer
    an insight was saved from. The first kind is `evaluation_investigation`, with ref
    `{ monitorId, idempotencyKey }`.
    - **Stamped server-side, never from the model.** Langy's team turn stores its source, echoes it
      in its completion fact and exposes it in the turn's tool context. Insight stamps it from that
      context; a source in the tool's arguments is ignored, and a turn with no source files none.
    - **Read through a stub until Langy lands it.** Insight reads the source through an interface
      that is a stub until the Langy team-turn work lands; while it is, a filing has no source and
      still files. `LangyApi.findTurnSource({ projectId, turnId })` comes later, for lookups after
      the turn.
    - **Same source, same insight.** Filing again with the same source (kind and ref, exactly)
      renews the existing insight through `lw.insight.renewed`, the existing renew path, and files
      no new one. A different ref, such as another `idempotencyKey`, files a new insight.
    - **Found by source.** `InsightApi.findBySource({ projectId, source })` matches kind and ref
      exactly, in that project only, and returns nothing for an unknown source.

### How ADR-005 reads with a team feed

- **An insight is a finding plus a next step**, unchanged. The buttons Langy writes on a card are
  the next steps it names.
- **The daily loop** runs per project schedule, not per person and board. The candidates for a
  renewal are the scope's open insights for the board, not one person's; what "open" means when
  readers' states differ is question 4.
- **D1, one thread per board:** the thread is the schedule's team conversation, owned by the
  project, not "the person's own". Every run continues it; a button press lands in it too.
- **Acted on** gains a step: pressing a Langy button or commenting, which is posted into the team
  conversation and recorded per member as `lw.insight.acted` (decision 14).
- **D4, outcomes:** seen, kept and done are counted across the team's readers of a team insight.
- D2, D3 and D5 are unchanged.

## Rationale / Trade-offs

A team feed gives one copy of a finding to the people who can act on it, which is what a project
schedule is for. ADR-003 accepted duplicates so each person kept control of their own Langy; with
one Langy per scope, there is one schedule and so one finding. The personal feed stays where a
person's own Langy still makes the finding. Keeping seen, done and kept per reader avoids one
person clearing the feed for everyone, at the cost of no shared "handled" state; the conversation
behind the card is where the team sees who did what.

## Consequences

- A team insight is a row with `audience` `"team"` (decision 11). The repository's owner `WHERE`
  (`ownedBy`) applies to `"person"` rows only; a team row is read by every reader of the project
  and appears in no one's personal feed, its filer's included. The read limit of 500 is per scope
  for the team feed and per owner for a personal feed.
- Filing still takes `analytics:view` for a personal insight. A team insight is filed by a team
  Langy turn, a schedule's run or not (decision 12).
- Reactions add one event, `lw.insight.acted`, and one read with four doors (decision 14);
  `turnSource` adds one optional field and a lookup by it (decision 15).
- The read hint for a team insight goes to every member's tab in the project, as today.
- The Insights page in a project shows the team feed, and the reader's own personal insights from
  before project schedules. A personal project shows the personal feed only.
- While team Langy's release flag is off, team insights are hidden and project schedules skip
  their runs; nothing is deleted (ADR-232, decision 17).
- ADR-003 is superseded for team items; personal insights and existing insights keep its rules.
  ADR-005's D1 is amended as above.

### Open questions

1. **Full access:** which permissions the team key holds, and so who is a team member who may
   press a card's buttons (ADR-232, question 1). Anyone whose membership is unclear is not a team
   member and reads the card with its buttons disabled (ADR-232, decision 6).
2. **Should lite members see the team feed?** They hold `analytics:view`, so decision 1 shows it
   to them, while ADR-232 keeps team conversations from them. ADR-232's rationale (falling back to
   private never shows a team conversation to someone who should not see it) covers conversations,
   not this feed. Decision 10 proposes accepting the wider case, every `analytics:view` holder
   reading a card built from team-key reads; the product owner may still narrow it for lite
   members.
3. **Name:** feed, agent feed or insights; parked.
4. **What "open" means for a renewal when readers differ.** Seen, done and kept stay per reader
   (decision 4), but a team insight is renewed once for the scope. When reader A marks a team
   insight done and reader B hasn't, is it still renewed for B?
5. **Should a team card's title and body be gated on the permissions of the data they were built
   from?** Decision 10's residue is the whole finding and its copy. Gating would close it for
   readers such as lite members and custom roles, at the cost of a card that reads differently
   for each reader.

## References

- [ADR-003](./003-personal-insights.md), [ADR-004](./004-daily-run.md),
  [ADR-005](./005-life-of-an-insight.md), [ADR-232](../../../dev/docs/adr/232-team-langy.md).
