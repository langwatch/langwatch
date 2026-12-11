# ADR-232: Team Langy: one Langy per scope, team and private conversations

**Date:** 2026-12-11

**Status:** Proposed

> One line: every Langy conversation has a scope and is either **team** or **private**. A scope
> has one Langy that every team conversation in it shares. A team member is a person who holds
> every permission the scope's team key holds, asked live on every read and write and never
> stored. The default case is a team chat at the natural scope; every edge case falls back to a
> private chat. Removing today's shared chats is proposed, not final.

## Context

- Today a Langy conversation belongs to the person who started it. The owner can share it with
  the project (`isShared` on `LangyConversation`, `modules/langy/contract/src/langy-conversation.ts`).
  A shared conversation is visible to every project member with Langy access: the live-update
  check answers `isShared || owner` (`canUserSeeLangyConversationUpdate` in
  `modules/langy/contract/src/conversation-update-visibility.ts`), and LWQL's Postgres view joins
  on the same flag (`lwql-postgres-visibility-overrides.rules.ts` in analytics).
- The product owners want Langy to work as a teammate in a project: one Langy that knows the
  whole project, conversations the team holds together, scheduled work that posts where the team
  can see it, and private chats that stay as they are. A mock app walked through the flows (open
  on a team chat, the new-chat chooser, Recent chats in two groups, daily insights as a team
  schedule, feed cards, a team chat with @mentions, a teammate's dashboard, losing access, coding
  agents). This record writes down the rules those flows assume.
- An earlier direction was "one infinite conversation per project". A later product decision
  (10 December) replaced it: many team conversations under one Langy per scope.
- Custom roles mean no fixed list of roles can say who is "on the team".
- A dashboard's data scope is Only me, Project or Organization (`DASHBOARD_SCOPES` in
  `modules/dashboard/contract/src/dashboard.ts`); a new LLM Ops board starts at Project.

## Decision

1. **Default cases are team chats; edge cases fall back to private** (product owner,
   2026-12-11). Where people would expect a team chat, at the natural scope, Langy gives one. Any
   edge case (a scope mismatch, a higher scope, a scope that changes partway through, membership
   that is unclear) falls back to a private chat. This principle settles the edge cases below;
   each one it settles says so.
2. **A conversation has a scope.** The scope is an LLM Ops project, a gateway project, a
   governance project, or a personal project (`team.isPersonal`, which holds coding agents). An
   aggregate project is read-only (`isAggregateProjectKind`) and gets no team Langy.
3. **A conversation is team or private.** A team conversation belongs to its scope: every team
   member reads it, writes in it and sees replies live. A private conversation is its owner's
   alone, and works as today. A personal project has private conversations only.
   - **A team conversation is never shared.** A request to mark a team conversation shared is
     refused, and the conversation stays unshared. While sharing exists, only a private
     conversation can be shared.
4. **A dashboard's chat follows the dashboard's data scope** (product owner, 2026-12-11).
   - A dashboard at Project scope (the LLM Ops default) has one team conversation of its own. It
     is a team conversation of its project like any other: the project's Langy serves it and it
     runs with the project's access. The next person who asks from the dashboard continues it.
   - A dashboard at a higher scope (Organization) has private chats only, each run on the person's
     own access. An Only me dashboard has private chats only.
   - When a dashboard's scope moves higher, asking Langy from it opens a private chat from then on.
     Its team conversation stays with the project's team, takes no new message from the
     dashboard, and a turn already running finishes on the project's key. (Settled by decision 1:
     the scope change is an edge case, so the dashboard falls back to private; the old team
     conversation keeps the audience it was written for.)
   - When it moves back to Project, its team conversation is its chat again (decision 1: the
     natural scope gets the team chat).
5. **One Langy per scope.** Every team conversation in a scope is served by the same Langy, so a
   new team conversation already knows what the others said. The runtime that makes this real is
   [ADR-233](./233-one-saved-langy-session-per-scope.md). Private conversations keep one Langy per
   conversation. Private Langy never shares a session or memory with a team Langy. It may look up
   a team conversation live, through a tool, only while the person is still a team member, and it
   never keeps a copy in its memory or session. That rule covers Langy, not the answers it has
   already given: an answer built from a lookup is a message of the private conversation and is
   stored there like any other. What happens to those answers when membership ends is open
   (question 5).
6. **A team member holds every permission the scope's team key holds.** The check is asked live
   on every read and every write, from the person's current permissions. Membership is never
   stored, so an access change takes effect at once and there is nothing to sync. A person whose
   membership is unclear, for example a custom role that lacks one of the key's permissions, is
   not a team member and gets private chats (settled by decision 1). Which permissions the team
   key holds is still open: see question 1.
7. **Losing membership closes team conversations, and keeps private ones.** Someone who stops
   being a team member sees the team conversations they wrote in as closed, with no messages
   shown, and can still start private conversations. Team conversations they never wrote in do
   not show at all.
8. **Team turns run on the scope's key; private turns on the person's.** A team turn runs on a key
   scoped to its project (or gateway) that can read and write there and nowhere else, and no person
   owns it. A Project dashboard's team conversation uses the same key. A private turn runs on the
   person's own access, everywhere they have it. Langy never reaches across projects by itself:
   cross-project access comes from Braids.
9. **Every message in a team conversation names its author.** Two or more members can post in
   the same conversation; messages queue while Langy is busy. Typing @ suggests team members only,
   and the person mentioned is notified.
10. **The panel opens on team.** In a scope that has team conversations, Langy opens on the
    scope's latest team conversation, marked Team with its members' faces. New chat offers a team
    conversation first and a private one second. Recent chats lists a Team group (schedule
    conversations included) and a Private group. A personal project shows no Team group and no
    chooser.
11. **Lite members get private Langy only.** Lite members, who hold no Langy permission today
    (`modules/authz/contract/src/roles.ts`), may chat privately with Langy and never read or join
    team conversations. One they wrote in before becoming a lite member shows as closed, by title
    only (decision 7). Viewers stay as they are (assumed).
12. **Proposed: remove shared chats completely, no migration** (requested by a product owner,
    2026-12-11; awaiting final sign-off). The product owner reports that nobody uses today's
    shared chats, so they are not turned into team chats: the flag and the sharing it grants are removed, and a conversation that was
    shared becomes its owner's private conversation. Until the sign-off lands, shared chats keep
    working as they do today, and their scenarios stay in force.

## Rationale / Trade-offs

A live check instead of a stored member list costs an authorisation read on every list, detail
and live update, and in return there is no membership table to keep in step with role changes,
custom roles or removals. Tying membership to the team key's permissions makes "member" and
"what a team turn can do" the same set: nobody can steer a team Langy to do what they could not
do by hand. The cost is that a person missing one permission of a custom role is locked out of
team conversations entirely; finer membership is parked until it is needed.

Falling back to private in every edge case never shows a team conversation to someone who
should not see it, and never runs a person's question on a key wider than their own. (The team
feed is a separate surface with its own reader rule, `analytics:view`; whether lite members
should read it is open in insight ADR-006.) The cost is that some
edge cases lose the shared memory of a team chat. That is the cheaper mistake, and a later
decision can widen a case once it is understood.

One Langy per scope gives the team one memory of the project. It also means a team member reads
what Langy learnt from conversations they did not take part in, which is the point of a team
chat. Keeping private Langy apart, and looking up team chats live rather than copying them,
stops private Langy fetching team content for a person once their access ends. Answers already
given in a private chat are open question 5.

Removing shared chats without a migration is the simplest end state: one sharing model, no
conversion rules, no chats that change audience under their owners. If the sign-off does not
come, the alternative is to keep `isShared` until team chats ship and then move shared chats to
team chats; this record would then be amended.

## Consequences

- Conversations gain a scope and a visibility, written by new events behind a new release flag.
  The membership check is one Langy service asking the authz `*Api`; nothing about membership is
  stored.
- Every read path that knows its reader filters team conversations by membership: the list, the
  detail and live updates (`conversation-update-visibility.ts`).
- LWQL's Postgres views name no reader ("A query names no reader",
  `lwql-postgres-visibility-overrides.rules.ts`), so they cannot ask membership, and the LWQL
  routes need only `analytics:view` (`analytics-lwql.trpc.ts`), which lite members and former team
  members hold; Langy's own LWQL skills query them too. So:
  - until the shared-chat sign-off, the views stay exactly as today and return shared
    conversations only (`isShared = true`), since decision 12 keeps shared chats working until
    then. A team conversation can never be marked shared (decision 3), so it is never returned;
  - once team Langy replaces `isShared`, the Langy views return no conversation at all, team or
    private. No LWQL path can then bypass membership, and nothing is less private than today;
  - querying one's own team conversations through LWQL waits on a reader-aware view (question 4).
- The team key is a run key no person owns (`mintRunKey` with no user, `modules/api-key`). Its
  exact permission set also defines membership, so it is decided once for both.
- Langy reads a dashboard's scope when a person asks from it, through the dashboard module's
  contract, and a scope change takes effect on the next question.
- If the removal of shared chats is signed off, a later PR deletes, with no data migration:
  - the `isShared` field: `IsShared` on the conversation projection, `isShared` on the list item,
    the detail, `LangyConversation` and the DTOs, and `isShared` and `sharedById` on
    `conversation_metadata_updated` (an event that keeps parsing them, unread, for stored
    history);
  - sharing in the visibility update: the `isShared` branch of
    `canUserSeeLangyConversationUpdate`, replaced by the membership check;
  - the `isShared` filter and join in the LWQL visibility override, replaced by a filter that
    returns no Langy conversation;
  - the share option of the conversation update command (`isShared` on `LangyUpdateByIdInput`),
    and the UI toggle that sends it (this record found no browser code that still sends it,
    outside test fixtures);
  - the shared-chat scenarios in `langy-event-sourced-conversations.feature`,
    `langy-event-sourced-frontend.feature` and `langy-local-permissions.feature`, and the
    shared-only LWQL visibility scenario "Per-user visibility is enforced at the approved view" in
    `specs/lwql/postgres-catalog.feature`, which changes to "no Langy conversation is returned";
  - the second Then step of "Analytics queries never return a team conversation" in
    `specs/langy/team-conversation.feature` ("the shared conversation is returned, as it is
    today"), which the `@pending-signoff` scenario "Analytics queries return no Langy
    conversation once sharing is removed" replaces.
    Dropping the Postgres column is an operator step, after no release reads it.
- Scenarios that describe the proposed removal carry the tag `@pending-signoff`: they state
  behaviour that waits for a product owner's sign-off. At sign-off the tag is removed (the
  scenarios then bind like any other); if the removal is rejected, the scenarios are deleted.
- Archiving a team conversation is out of scope for now: no one archives it, and it comes with
  team moderation later.
- No code changes in this PR.

### Open questions

1. **What "full access" means under custom roles.** Assumed: the person holds every permission
   the scope's team key holds, checked live; anyone else gets private chats (decision 1). The
   team key's permission set is not chosen yet, and a product owner has not confirmed the
   assumption.
2. **Shared chats.** The removal in decision 12 waits for the second product owner's sign-off.
3. **Should a personal schedule's key be limited to its board's scope?** A personal schedule,
   including one on a board above Project scope, acts with every permission its person holds
   (insight ADR-004, amendment 2026-12-11). A planted instruction in trace text could then reach
   anything that person can write, in any project.
4. **Should team members be able to query their team conversations through LWQL?** It needs a
   reader-aware view first.
5. **Are private answers built from a team lookup kept for a former member, or hidden when
   membership ends?** Decisions 5 and 7 do not cover it: a former member can reopen their private
   conversation and read team content in those answers. Keep: the answer belongs to the person's
   own conversation, as anything else they once read does. Hide: those answers close like team
   content, which means marking which private messages drew on a lookup.

## References

- Related ADRs: [ADR-046](./046-event-sourced-langy-conversations.md) (conversation events,
  the metadata event that carries sharing), [ADR-047](./047-langy-foundations.md) (caller-scoped
  session key), [ADR-233](./233-one-saved-langy-session-per-scope.md) (runtime), insight
  [ADR-006](../../../modules/insight/adrs/006-team-feed.md) (team feed),
  insight [ADR-004](../../../modules/insight/adrs/004-daily-run.md) (schedules).
- Specs: `specs/langy/team-conversation.feature`, `specs/langy/team-feed.feature`.
