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
   - When it moves from Project to Only me, decision 16 applies.
5. **One Langy per scope.** Every team conversation in a scope is served by the same Langy, so a
   new team conversation already knows what the others said. The runtime that makes this real is
   [ADR-233](./233-one-saved-langy-session-per-scope.md). Private conversations keep one Langy per
   conversation. Private Langy never shares a session or memory with a team Langy. It may look up
   a team conversation live, through a tool, only while the person is still a team member, and it
   never keeps a copy in its memory or session. That rule covers Langy, not the answers it has
   already given: an answer built from a lookup is a message of the private conversation and is
   stored there like any other. What happens to those answers when membership ends is open
   (question 5). Decision 13 proposes taking the lookup away from private turns, as one of its
   mitigations; until its sign-off, this lookup stays.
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
   comes from Braids ([ADR-201](./201-braids-show-matching-spans-in-another-projects-traces.md)).
   A private turn runs on the person's own access; what that reaches is decision 13.
   - **The team key reads nothing a person owns.** No person owns the key, so it has no viewer:
     every Only me dashboard reads to it as a board that was deleted, as it does to anyone but
     its author. It holds no permission that reads another person's private conversation, which
     answers a team turn as a conversation that does not exist. This holds for a team turn, a
     project schedule's run and the scope's saved session
     ([ADR-233](./233-one-saved-langy-session-per-scope.md)) alike.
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
    shared chats, so they are not turned into team chats: the flag and the sharing it grants are
    removed, and a conversation that was shared becomes its owner's private conversation. Until
    the sign-off lands, shared chats keep working as they do today, and their scenarios stay in
    force.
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
    - **How this fits "schedules run in their own scope".** A schedule's scope is whatever owns
      it. A project schedule belongs to its project, so its scope is that project (decision 8). A
      personal schedule belongs to a person, so its scope is that person's own access: every
      project they hold a permission in. Whether a personal schedule should be narrowed to its
      board's projects is question 3.
    - Team turns are unchanged: decision 8 holds them to their scope, and the rule that Langy
      never crosses projects by itself applies to team turns only.
    - **An Organization dashboard's chat is private** (decision 4), so it runs under this
      decision like any private turn: it acts with the person's permissions in every project they
      hold them in, not only in the projects the board reads. The board's projects are only where
      it starts. A board whose scope moves higher gets the same from its next question. This is
      decision 1 applied: the default case, a Project board, is a team chat on the project's key;
      a higher scope, or one that moves higher, is an edge case and goes private.
    - **Where project B's data could reach project A, and proposed mitigations.** A private turn
      that reads project B can sit in a conversation of project A. Without limits, B's data would
      reach A's members three ways. Each mitigation below is proposed with this decision, for the
      same sign-off, and its scenario carries `@pending-signoff`:
      - _Verbatim traces._ Today a turn is forwarded verbatim as a trace into its conversation's
        project, on the conversation's key ("Forwarded traces land in the customer's project",
        `specs/langy/langy-otel-tracing.feature`), where every member with `traces:view` reads
        it, people with no access to B included. Mitigation: a private turn's trace stays in the
        person's own scope. It goes to the person's personal project, which only they read, and
        never to the project the conversation sits in. A personal schedule's run and an
        Organization dashboard's chat follow the same rule.
      - _Sharing._ Decision 12 keeps sharing working until its own sign-off, so an owner could
        share a conversation holding B's data with A, and the shared-only LWQL view would return
        it. Mitigation: a private conversation in which a turn read a project other than its own
        cannot be shared. The request is refused and the conversation stays unshared.
      - _The team lookup._ Decision 5's lookup lets a private turn read a team conversation. With
        a key that spans projects, a lookup asked against the wrong project would show one
        project's team content to someone who is not on that team. Mitigation: the team lookup
        tool runs on team turns only, and a team turn uses it within its own scope. A private turn
        has no lookup tool, so it never reads a team conversation. Decision 5 stays in force
        until the sign-off.
      - _Writes from an unwatched run._ A personal schedule's run reads trace text with nobody
        watching, and under this decision it could write anything its person can, in any
        project. Mitigation: a personal schedule's run writes nothing (decision 18, proposed
        separately).
    - Until the sign-off lands, ADR-047 §B holds and a private turn's key stays project-scoped.
      Whether a personal schedule should be narrowed to its board's scope is question 3.
14. **Proposed, for product owner review: a team conversation connects no local folder.** A local
    folder (`specs/langy/langy-local-permissions.feature`) sits on one person's machine, and its
    permission cards answer to that person. A team conversation has no owner and any team member
    drives its turns, so it holds no folder (settled by decision 1: whose machine a teammate's
    turn may act on is an edge case, so the folder stays private):
    - a request to connect a folder to a team conversation is refused, and a private conversation
      is offered instead;
    - a team turn, a project schedule's run included, never opens a folder request, runs a folder
      call or raises a permission card, and nobody answers a card through a team conversation;
    - a key minted for a team turn never names a folder;
    - a folder connects to a private conversation only, and answers to that conversation's owner
      as it does today.
15. **A schedule on a dashboard follows the dashboard's scope, as its chat does** (decisions 1 and
    4; insight ADR-004, amendment 2026-12-11). Daily insights on a Project board is a project
    schedule: it runs on the project's team key, with full project access in its own scope
    (decision 18 proposes narrowing its run to reads), and files to the team feed. On a board at a
    higher scope it is a personal schedule of the person who turns it on: it runs under decision
    13 and files to their personal feed. A project schedule has no owner, so when its board's
    scope moves higher the project schedule stops, and whoever turns Daily insights on again gets
    a personal schedule of their own (settled by decision 1: the scope change is an edge case, so
    new work goes private).
    - **Proposed, for product owner review: an Only me board's schedule is personal.** A board
      visible only to its author gets a personal schedule of that author, run under decision 13,
      and its findings go to the author's personal feed, never the team feed. A project schedule
      whose board moves to Only me stops (decision 16).
16. **A Project dashboard moved to Only me goes private** (settled by decision 1: the scope change
    is an edge case, and Only me is the most private scope).
    - Its team conversation closes to everyone but the board's author. Other team members see it
      as closed, as decision 7 describes: title only, no messages, and their reads of its
      messages and their messages to it are refused. The author still reads it. It takes no new
      message from the dashboard; asking Langy from the board opens a private chat (decision 4).
    - Its project schedule stops and runs no more. A run already under way files nothing: the
      gate asked again before filing (insight ADR-004) reads the board on the team key, which
      reads an Only me board as deleted (decision 8). Turning Daily insights on again is decision
      15's Only me case.
    - It stops feeding the team feed: nothing about the board is filed there after the move.
    - What the scope's team Langy learnt about the board while it was at Project scope stays in
      the team's saved session (ADR-233), since the team could see the board then. From the move
      on, the team key reads the board as deleted, so nothing newer reaches the team.
    - When it moves back to Project, the team conversation reopens to the team and is its chat
      again (decision 4).
17. **Switching team Langy off hides its data and deletes none** (fail-safe). Team Langy ships
    behind a release flag. While the flag is off for an organisation, Langy works as it does
    today: no Team marker, no New chat chooser, no Team group in Recent chats, and Daily insights
    on any board is today's per-person schedule, filing to the person's own inbox. Hidden, not
    deleted, is the fail-safe answer: nobody loses work to a flag change, and nothing the team
    wrote is shown to anyone while the feature is off. When the flag is switched off after team
    conversations and team insights exist:
    - team conversations are not listed, answer a read by id as a conversation that does not
      exist, take no message and start no turn, and the scope's saved session is not resumed;
    - team insights show in no feed and answer a read by id as an unknown insight, and their
      buttons and Comment take no press;
    - project schedules do not run: each due run is recorded as skipped with its reason, and
      these skips never turn a schedule off;
    - private conversations and personal insights are unaffected;
    - nothing is deleted. Switching the flag back on shows every team conversation and team
      insight again, with their messages, and project schedules run from their next due time.
18. **Proposed (security review, 2026-12-11), narrows the owner's answer, for owner sign-off: a
    schedule's unattended run only reads, and a change needs a turn a person starts.** A run reads
    trace text nobody vetted, and the customer's own end users write part of it; they are members
    of nothing. So every schedule run, project or personal, would keep insight ADR-004's read-only
    guard ("Langy only reads"): its key would hold the unattended view allowlist
    (`modules/langy/specs/langy-unattended-turn.feature`), drawn from the team key's permissions
    for a project schedule and from the person's for a personal one, and ingest of its own trace,
    and nothing else.
    - What a run would change, for example a broken graph it notices, it would offer as a button
      on its card. The change would be made in the team turn that a team member's press starts,
      on the team key, with the choice posted under their name. This narrows the product owner's
      answer, "Schedules run at full project access in their own scope": the change still
      happens, once a person has asked for it. Until the owner signs it off, the owner's rule
      stands: a project schedule's run may write in its own scope.
    - **A shared session carries a planted instruction forward.** ADR-004's rule that every later
      turn in a run's conversation keeps the run's limits rested on that conversation having a
      history of its own. Every team conversation of a scope shares one saved session (ADR-233),
      so trace text that a run, or any team turn, read is in the history of every later team turn,
      and compaction can carry it forward. A later team turn runs on the write-capable team key
      and could act on it. This holds whether or not this decision is signed off; the decision
      only keeps unattended runs from acting on it. What bounds a team turn is the team key's
      write set inside its project. Scenarios check that Langy does not follow a planted
      instruction; that is a check on the model, not a gate.
    - A personal schedule's conversation is its person's own, so under this decision the old
      reply limit would hold there: every later turn in it keeps the run's read-only key.

## Rationale / Trade-offs

A live check instead of a stored member list costs an authorisation read on every list, detail and
live update, and in return there is no membership table to keep in step with role changes, custom
roles or removals. Tying membership to the team key's permissions makes "member" and "what a team
turn can do" the same set: no member can steer a team Langy past their own authority. That does
not hold for trace text. The customer's own end users write part of it and are members of nothing,
so an instruction planted there can steer a team turn that reads it. The blast radius is any write
the team key holds, inside its project, an unattended project schedule run included until decision
18's proposed guard is signed off. The cost of the tie is that a person missing one permission of
a custom role is locked out of team conversations entirely; finer membership is parked until it is
needed.

Falling back to private in every edge case never shows a team conversation to someone who
should not see it, and never runs a person's question on a key wider than their own. (The team
feed is a separate surface with its own reader rule, `analytics:view`: every holder reads what a
team-key read found, which insight ADR-006 decision 10 accepts.) The cost is that some edge cases
lose the shared memory of a team chat. That is the cheaper mistake, and a later
decision can widen a case once it is understood.

One Langy per scope gives the team one memory of the project. It also means a team member reads
what Langy learnt from conversations they did not take part in, which is the point of a team
chat. Keeping private Langy apart, and looking up team chats live rather than copying them,
stops private Langy fetching team content for a person once their access ends. Answers already
given in a private chat are open question 5.

Running private turns and personal schedules on the person's full permissions (decision 13) makes
private Langy as capable as its person, which is what a person expects of their own chat, coding
agent or Organization board. The cost is reach: a leaked private key, or an instruction planted in
trace text that a personal schedule reads unwatched, can now do anything the person can do in any
project, not only in one (question 3). Its proposed mitigations keep what a private turn read in
another project out of the conversation's project (its trace, sharing and the team lookup) and
keep a personal schedule's run from writing (decision 18). Team turns keep their project bound,
but only as a scope: inside the project a team turn can do whatever the team key can, and that set
is not chosen yet (question 1).

Keeping every schedule run read-only (decision 18, proposed) would cost a step: a fix a run finds
waits for a team member to press it. In return nothing an outsider plants in a trace is acted on
while nobody is watching. It does not close the shared session: planted text read by any team turn
stays in the scope's session, and a later team turn on the write-capable key could act on it.

Keeping local folders out of team conversations (decision 14) means a team chat cannot do local
code work; a person who wants Langy on their own checkout continues in a private chat. That is
cheaper than deciding whose machine a teammate's turn may touch and who answers its cards.

Removing shared chats without a migration is the simplest end state: one sharing model, no
conversion rules, no chats that change audience under their owners. If the sign-off does not
come, the alternative is to keep `isShared` until team chats ship and then move shared chats to
team chats; this record would then be amended.

## Consequences

- Conversations gain a scope and a visibility, written by new events behind a new release flag
  (decision 17). The membership check is one Langy service asking the authz `*Api`; nothing
  about membership is stored.
- Every read path that knows its reader filters team conversations by membership: the list, the
  detail and live updates (`conversation-update-visibility.ts`).
- LWQL's Postgres views name no reader (the same file says so of Only me boards: "A query names
  no reader", `lwql-postgres-visibility-overrides.rules.ts`), so they cannot ask membership. The
  LWQL routes ask `analytics:view` (`analytics-lwql.trpc.ts`) and the Langy views also
  `langy:view` (`lwql-postgres-view-catalog.rules.ts`), which former team members can still hold;
  lite members would hold both if private Langy reaches them through `langy:view` (decision 11,
  question 7). Langy's own LWQL skills query the views too. So (proposed, for product owner
  review):
  - until the shared-chat sign-off, the views stay exactly as today and return shared
    conversations only (`isShared = true`), since decision 12 keeps shared chats working until
    then. A team conversation can never be marked shared (decision 3), so it is never returned;
  - once team Langy replaces `isShared`, the Langy views return no conversation at all, team or
    private. No LWQL path can then bypass membership, and nothing is less private than today;
  - querying one's own team conversations through LWQL waits on a reader-aware view (question 4).
- The team key is a run key no person owns (`mintRunKey` with no user, `modules/api-key`). Its
  exact permission set also defines membership, so it is decided once for both.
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
    `specs/lwql/postgres-catalog.feature`, which changes to "no Langy conversation is returned".
- Dropping the Postgres column is an operator step, after no release reads it.
- Scenarios that state a Proposed decision of this record carry the tag `@pending-signoff`, with
  a comment naming the decision: they state behaviour that waits for a product owner's sign-off.
  At sign-off the tag is removed (the scenarios then bind like any other); if the decision is
  rejected, the scenarios are deleted.
- No product code changes in this PR; it lists the two new feature files in the feature-parity
  exemption lists (`check-feature-parity.ts` and `tools/featureparity/lists.go`).

### Open questions

1. **What "full access" means under custom roles.** Assumed: the person holds every permission
   the scope's team key holds, checked live; anyone else gets private chats (decision 1). The
   team key's permission set is not chosen yet, and a product owner has not confirmed the
   assumption.
2. **Shared chats.** The removal in decision 12 waits for the second product owner's sign-off.
3. **Should a personal schedule's key be limited to its board's scope?** Under decision 13 a
   personal schedule, including one on a board above Project scope or on an Only me board, acts
   with every permission its person holds, in every project they hold it in (decision 15;
   insight ADR-004, amendment 2026-12-11). A planted instruction in trace text could then reach
   anything that person can write, in any project, unless decision 18 is signed off too. Even
   read-only, the run reads far more than its board needs.
4. **Should team members be able to query their team conversations through LWQL?** It needs a
   reader-aware view first.
5. **Are private answers built from a team lookup kept for a former member, or hidden when
   membership ends?** Decisions 5 and 7 do not cover it: a former member can reopen their private
   conversation and read team content in those answers. Keep: the answer belongs to the person's
   own conversation, as anything else they once read does. Hide: those answers close like team
   content, which means marking which private messages drew on a lookup.
6. **Who reads a Langy turn's trace?** Every turn is forwarded verbatim into its conversation's
   project, where every member with `traces:view` reads it. So a project member who is not a team
   member can read a team turn there, and any of them can read a private turn that decision 13's
   trace limit does not cover. Decisions 3 and 7 speak of the conversation, not of its trace.
7. **How do lite members get private Langy (decision 11)?** If it is through `langy:view`, they
   also pass the gate of LWQL's Langy views, which return shared conversations until decision 12
   lands.

## References

- Related ADRs: [ADR-046](./046-event-sourced-langy-conversations.md) (conversation events,
  the metadata event that carries sharing), [ADR-047](./047-langy-foundations.md) (caller-scoped
  session key, amended by decision 13 once signed off), [ADR-233](./233-one-saved-langy-session-per-scope.md) (runtime), insight
  [ADR-006](../../../modules/insight/adrs/006-team-feed.md) (team feed),
  insight [ADR-004](../../../modules/insight/adrs/004-daily-run.md) (schedules),
  [ADR-201](./201-braids-show-matching-spans-in-another-projects-traces.md) (Braids).
- Specs: `specs/langy/team-conversation.feature`, `specs/langy/team-feed.feature`,
  `specs/langy/langy-local-permissions.feature` (folders, decision 14).
