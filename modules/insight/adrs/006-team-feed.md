# ADR-006: One team feed per scope, and a personal feed for personal schedules

**Date:** 2026-12-11

**Status:** Proposed. Supersedes [ADR-003](./003-personal-insights.md) once Decided, and amends
[ADR-005](./005-life-of-an-insight.md).

**Behavioural contract:** [Team feed](../../../specs/langy/team-feed.feature), and the rule
"A project schedule files to the team feed" in [Insights inbox](../specs/insight-inbox.feature).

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
   pressed it, and Langy carries on there.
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
  before project schedules. A personal project shows the personal feed only.
- While team Langy's release flag is off, team insights are hidden and project schedules skip
  their runs; nothing is deleted (ADR-232, decision 17).
- ADR-003 is superseded once this record is Decided. ADR-005's D1 is amended as above.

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
