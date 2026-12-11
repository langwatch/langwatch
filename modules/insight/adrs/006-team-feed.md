# ADR-006: One team feed per scope, and a personal feed for personal schedules

**Date:** 2026-12-11

**Status:** Proposed. Supersedes [ADR-003](./003-personal-insights.md) once accepted, and amends
[ADR-005](./005-life-of-an-insight.md).

**Behavioural contract:** [Team feed](../../../specs/langy/team-feed.feature), and the rule
"A team schedule files to the team feed" in [Insights inbox](../specs/insight-inbox.feature).

## Context

ADR-003 made an insight one person's: the Langy that made it was that person's, so only they read
it. Team Langy ([ADR-232](../../../dev/docs/adr/232-team-langy.md)) changes whose Langy it is. A
scope (an LLM Ops, gateway or governance project) has one Langy, its schedules belong to the
project, and each schedule posts into one team conversation
([ADR-004](./004-daily-run.md), amended 2026-12-11). A finding from such a run is for the team,
not for the person who happened to turn the schedule on. Personal and coding-agent projects keep
personal schedules, whose findings are still one person's.

ADR-005 (Proposed) describes the life of an insight, from found to retired, for a person's inbox.
Its rules about what an insight is hold for a team feed too; who reads it changes.

## Decision

1. **One team feed per scope.** An insight filed by a project schedule belongs to the scope and
   names no owner. Every project member who may read insights (`analytics:view`, as today) reads
   the same feed, in the list and by id. That includes lite members, who hold `analytics:view`
   (`modules/authz/contract/src/roles.ts`) but never see team conversations (ADR-232, decision
   11): they read a card whose conversation they cannot open. Whether they should is open
   (question 2).
2. **The personal feed stays, for personal schedules.** A personal schedule (in a personal or
   coding-agent project, on a dashboard above Project scope, or on an Only me dashboard) files
   into its person's personal feed, and ADR-003's rules hold there: only the owner reads and acts, and another person's
   insight answers as an unknown one. An insight saved by hand from a chat stays its saver's.
3. **Existing insights stay personal** (assumed). Nothing is moved: an insight filed before team
   schedules keeps its owner, and only its owner reads it.
4. **Seen, done and kept stay per reader** (assumed). One person marking a team insight done does
   not move it for the rest of the team. `InsightReaderProjection` already holds one row per
   reader for this (ADR-003, consequences).
5. **A feed card asks one question and carries Langy's buttons.** A team insight shows one
   summary line, the buttons Langy wrote for it, and Comment, which is always there. Pressing a
   button or sending a comment posts into the schedule's team conversation as the person who
   pressed it, and Langy carries on there.
6. **Only team members press.** A project member who is not a team member of the scope
   (ADR-232, decision 6) sees the card with its buttons and Comment disabled, and a "Read-only
   access" tooltip. That tooltip is the only explaining copy.
7. **A schedule on a dashboard follows the dashboard's scope** (ADR-232, decisions 4 and 15;
   ADR-004, amendment 2026-12-11). A Project board's schedule files to the team feed; a board at
   a higher scope gets a personal schedule that files to its person's personal feed. An Only me
   board's schedule is its author's personal schedule and never files to the team feed
   (proposed, ADR-232 decision 15).
8. **A run that finds nothing says so** (assumed). It posts that nothing was filed into its
   schedule's conversation and leaves the feed unchanged.
9. **A press whose conversation is gone starts a new one** (assumed). When a project schedule's
   team conversation was archived, a press on one of its insights gives the schedule a new team
   conversation, and the press is posted there.

### How ADR-005 reads with a team feed

- **An insight is a finding plus a next step**, unchanged. The buttons Langy writes on a card are
  the next steps it names.
- **The daily loop** runs per project schedule, not per person and board. The candidates for a
  renewal are the scope's open insights for the board, not one person's; what "open" means when
  readers' states differ is question 4.
- **D1, one thread per board:** the thread is the schedule's team conversation, owned by the
  project, not "the person's own". Every run continues it; a button press lands in it too.
- **Acted on** gains a step: pressing a Langy button or commenting, which is recorded as a
  message in the team conversation.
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

- `ownerUserId` on the filed event and `InsightProjection` is null for a team insight, which names
  its scope instead. The repository's owner `WHERE` applies to personal insights only, and the read
  limit of 500 is per scope for the team feed and per owner for a personal feed.
- Filing still takes `analytics:view` for a personal insight. A team insight is filed only by its
  schedule's run.
- The read hint for a team insight goes to every member's tab in the project, as today.
- The Insights page in a project shows the team feed, and the reader's own personal insights from
  before team schedules. A personal project shows the personal feed only.
- ADR-003 is superseded once this record is accepted. ADR-005's D1 is amended as above.
- No code changes in this PR.

### Open questions

1. **Full access:** which permissions the team key holds, and so who is a team member who may
   press a card's buttons (ADR-232, question 1). Anyone whose membership is unclear is not a team
   member and reads the card with its buttons disabled (ADR-232, decision 6).
2. **Should lite members see the team feed?** They hold `analytics:view`, so decision 1 shows it
   to them, while ADR-232 keeps team conversations from them. ADR-232's rationale (falling back to
   private never shows a team conversation to someone who should not see it) covers conversations,
   not this feed.
3. **Name:** feed, agent feed or insights; parked.
4. **What "open" means for a renewal when readers differ.** Seen, done and kept stay per reader
   (decision 4), but a team insight is renewed once for the scope. When reader A marks a team
   insight done and reader B hasn't, is it still renewed for B?

## References

- [ADR-003](./003-personal-insights.md), [ADR-004](./004-daily-run.md),
  [ADR-005](./005-life-of-an-insight.md), [ADR-232](../../../dev/docs/adr/232-team-langy.md).
