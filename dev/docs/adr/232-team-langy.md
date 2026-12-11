# ADR-232: Team Langy: one Langy per scope, team and private conversations

**Date:** 2026-12-11

**Status:** Proposed. Decision 13 would amend [ADR-047](./047-langy-foundations.md) §B.

> One line: every Langy conversation has a scope and is either **team** or **private**. A scope
> has one Langy that every team conversation in it shares. A team member is a person who holds
> every permission the scope's team key holds, asked live on every read and write and never
> stored. The default case is a team chat at the natural scope; every edge case falls back to a
> private chat. Decisions marked Proposed (removing shared chats among them) wait for a product
> owner's sign-off.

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
   alone, and works as today except for what its turns may reach (decision 13). A personal
   project has private conversations only.
   - **Proposed, for product owner review: a team conversation is never shared.** A request to
     mark a team conversation shared is refused, and the conversation stays unshared. While
     sharing exists, only a private conversation can be shared.
4. **A dashboard's chat follows the dashboard's data scope** (product owner, 2026-12-11).
   - A dashboard at Project scope (the LLM Ops default) has one team conversation of its own. It
     is a team conversation of its project like any other: the project's Langy serves it and it
     runs with the project's access. The next person who asks from the dashboard continues it.
   - A dashboard at a higher scope (Organization) has private chats only, each run on the person's
     own access (decision 13 says what that access reaches). An Only me dashboard has private
     chats only.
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
   scoped to its project (an LLM Ops, gateway or governance project, decision 2) that can read and
   write there and nowhere else, and no person owns it. A Project dashboard's team conversation
   uses the same key. A team turn never reaches across projects by itself: cross-project access
   comes from Braids. A private turn runs on the person's own access; what that reaches is
   decision 13.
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
13. **Proposed: private turns and personal schedules run with the person's full permissions**
    (from the product owner's answers; amends [ADR-047](./047-langy-foundations.md) §B; awaiting
    sign-off).
    - A private conversation's turn, and a personal schedule's run (decision 15 and insight
      ADR-004, amendment 2026-12-11), act with every permission the person holds, in every
      project they hold it in. Personal coding agents and dashboards inherit the person's full
      permissions in the same way.
    - ADR-047 §B mints a per-session key narrowed to the Langy permission set and to one project.
      For these turns that narrowing is lifted, and its ceiling stays: the key is owned by the
      person and clamped to their own authority, so a turn never does what they could not do by
      hand.
    - Team turns are unchanged: decision 8 holds them to their scope, and the rule that Langy
      never crosses projects by itself applies to team turns only.
    - **An Organization dashboard's chat is private** (decision 4), so it runs under this
      decision: it can read each project the board reads, as far as the person can read it, and
      nothing the person cannot. A board whose scope moves higher gets the same from its next
      question. This is decision 1 applied: the default case, a Project board, is a team chat on
      the project's key; a higher scope, or one that moves higher, is an edge case and goes
      private.
    - Until the sign-off lands, ADR-047 §B holds and a private turn's key stays project-scoped.
      Whether a personal schedule should be narrowed to its board's scope is question 3.
14. **Proposed, for product owner review: a team conversation connects no local folder.** A local
    folder (`specs/langy/langy-local-permissions.feature`) sits on one person's machine, and its
    permission cards answer to that person. A team conversation has no owner and any team member
    drives its turns, so it holds no folder:
    - a request to connect a folder to a team conversation is refused, and a private conversation
      is offered instead;
    - a team turn, a project schedule's run included, never opens a folder request, runs a folder
      call or raises a permission card, and nobody answers a card through a team conversation;
    - a key minted for a team turn never names a folder;
    - a folder connects to a private conversation only, and answers to that conversation's owner
      as it does today.

    Settled by decision 1: whose machine a teammate's turn may act on is an edge case, so the
    folder stays private.

15. **A schedule on a dashboard follows the dashboard's scope, as its chat does** (decisions 1 and
    4; insight ADR-004, amendment 2026-12-11). Daily insights on a Project board is a project
    schedule: it runs on the project's team key and files to the team feed. On a board at a
    higher scope, or one whose scope moves higher, it is a personal schedule of the person who
    turned it on: it runs under decision 13 and files to their personal feed.
    - **Proposed, for product owner review: an Only me board's schedule is personal.** A board
      visible only to its author gets a personal schedule of that author, run under decision 13,
      and its findings go to the author's personal feed, never the team feed.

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

Running private turns and personal schedules on the person's full permissions (decision 13)
makes private Langy as capable as its person, which is what a person expects of their own chat,
coding agent or Organization board. The cost is reach: a leaked private key, or an instruction
planted in trace text that a personal schedule reads unwatched, can now do anything the person
can do in any project, not only in one (question 3). Team turns keep their project bound because
no person stands behind a team key.

Keeping local folders out of team conversations (decision 14) means a team chat cannot do local
code work; a person who wants Langy on their own checkout continues in a private chat. That is
cheaper than deciding whose machine a teammate's turn may touch and who answers its cards.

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
- LWQL's Postgres views name no reader (the same file says so of Only me boards: "A query names
  no reader", `lwql-postgres-visibility-overrides.rules.ts`), so they cannot ask membership, and
  the LWQL routes need only `analytics:view` (`analytics-lwql.trpc.ts`), which lite members and
  former team members hold; Langy's own LWQL skills query them too. So (proposed, for product
  owner review):
  - until the shared-chat sign-off, the views stay exactly as today and return shared
    conversations only (`isShared = true`), since decision 12 keeps shared chats working until
    then. A team conversation can never be marked shared (decision 3), so it is never returned;
  - once team Langy replaces `isShared`, the Langy views return no conversation at all, team or
    private. No LWQL path can then bypass membership, and nothing is less private than today;
  - querying one's own team conversations through LWQL waits on a reader-aware view (question 4).
- The team key is a run key no person owns (`mintRunKey` with no user, `modules/api-key`). Its
  exact permission set also defines membership, so it is decided once for both.
- A worker keeps the LangWatch key it started with, so the key's role (`person`, `read_only` or
  `team`, never the key) is part of the worker manager's reuse signature: a team or read-only
  turn never runs on a worker started with a person's key. The panel's warm skips team
  conversations, whose first turn starts the worker on the team key.
- A turn asks the release and membership once and passes that one answer to every check it makes,
  the team key's mint included; a team conversation that then reads as gone refuses the turn.
  A failed answer only takes team away: a new conversation starts private, a turn in an existing
  team conversation is refused, and a turn in an existing private conversation never asks.
- If decision 13 is signed off, the private key changes shape: today it is minted for one project
  (ADR-047 §B; `mintRunKey` takes one `projectId`, `modules/api-key/contract/src/api-key.run-key.ts`).
  The PR that builds it chooses the shape and amends ADR-047 §B with it.
- A folder connection, its requests and its permission cards check that their conversation is
  private (decision 14), as well as that the caller owns it.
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
    `langy-event-sourced-frontend.feature` and `langy-local-permissions.feature` (for folders,
    the rule "A shared folder answers only to the owner of its conversation"; a team conversation
    never holds a folder at all, decision 14), and the
    shared-only LWQL visibility scenario "Per-user visibility is enforced at the approved view" in
    `specs/lwql/postgres-catalog.feature`, which changes to "no Langy conversation is returned";
  - the last step, an And step, of "Analytics queries never return a team conversation" in
    `specs/langy/team-conversation.feature` ("the shared conversation is returned, as it is
    today"), which the `@pending-signoff` scenario "Analytics queries return no Langy
    conversation once sharing is removed" replaces.
    Dropping the Postgres column is an operator step, after no release reads it.
- Scenarios that state a Proposed decision of this record carry the tag `@pending-signoff`: they
  state behaviour that waits for a product owner's sign-off. At sign-off the tag is removed (the
  scenarios then bind like any other); if the decision is rejected, the scenarios are deleted.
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
   including one on a board above Project scope or on an Only me board, acts with every
   permission its person holds (decisions 13 and 15; insight ADR-004, amendment 2026-12-11). A
   planted instruction in trace text could then reach anything that person can write, in any
   project.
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
  session key, amended by decision 13 once signed off), [ADR-233](./233-one-saved-langy-session-per-scope.md) (runtime), insight
  [ADR-006](../../../modules/insight/adrs/006-team-feed.md) (team feed),
  insight [ADR-004](../../../modules/insight/adrs/004-daily-run.md) (schedules).
- Specs: `specs/langy/team-conversation.feature`, `specs/langy/team-feed.feature`,
  `specs/langy/langy-local-permissions.feature` (folders, decision 14).
