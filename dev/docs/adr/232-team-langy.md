# ADR-232: Team Langy: one Langy per scope, team and private conversations

**Date:** 2026-12-11

**Status:** Proposed, Decided in part. Each decision is labelled Decided, Proposed or Assumed (see
the start of Decision); one with no label is this record's design and is decided with the record.
Decision 13 amends [ADR-047](./047-langy-foundations.md) §B, decision 12 retires the shared-chat
scenarios, decision 18 would amend insight ADR-004's guard, and decision 19 would replace
its read-only rule for team run conversations.

> One line: every Langy conversation has a scope and is either **team** or **private**. A scope
> has one Langy that every team conversation in it shares. A team member is a person who holds
> every permission the scope's team key holds, asked live on every read and write and never
> stored. The default case is a team chat at the natural scope; every edge case falls back to a
> private chat. Decisions labelled Proposed or Assumed wait for the product owner's sign-off.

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

Each decision carries one label, or none:

- **Decided**: the product owner decided it, named with the date, in substance as written.
  "Decided by decision 1" means decision 1 applied to one of the edge cases it names, by falling
  back to private.
- **Proposed**: this record, or a review of it, proposes it, and it waits for the product owner's
  sign-off. Until then the rule it would change stands.
- **Assumed**: a default nobody has confirmed. It waits for the product owner's sign-off too.
- No label: this record's design for the decided direction, decided with the record.

1. **Decided: default cases are team chats; edge cases fall back to private** (product owner,
   2026-12-11). Where people would expect a team chat, at the natural scope, Langy gives one. Any
   edge case (a scope mismatch, a higher scope, a scope that changes partway through, membership
   that is unclear) falls back to a private chat. Each edge case below that this settles says
   "Decided by decision 1".
2. **A conversation has a scope.** The scope is an LLM Ops project, a gateway project, a
   governance project, or a personal project (`team.isPersonal`, which holds coding agents). An
   aggregate project is read-only (`isAggregateProjectKind`) and gets no team Langy.
3. **A conversation is team or private.** A team conversation belongs to its scope: every team
   member reads it, writes in it and sees replies live. A private conversation is its owner's
   alone, and works as today except for what its turns may reach (decision 13). A personal
   project has private conversations only.
   - **Proposed: a team conversation is never shared.** A request to
     mark a team conversation shared is refused, and the conversation stays unshared. While
     sharing exists, only a private conversation can be shared.
4. **Decided: a dashboard's chat follows the dashboard's data scope** (product owner, 2026-12-11:
   a higher scope, or one moving higher, goes private).
   - A dashboard at Project scope (the LLM Ops default) has one team conversation of its own. It
     is a team conversation of its project like any other: the project's Langy serves it and it
     runs with the project's access. The next person who asks from the dashboard continues it.
   - A dashboard at a higher scope (Organization) has private chats only, each run on the person's
     own access (decision 13 says what that access reaches). An Only me dashboard has private
     chats only.
   - When a dashboard's scope moves higher, asking Langy from it opens a private chat from then on.
     Its team conversation stays with the project's team, takes no new message from the
     dashboard, and a turn already running finishes on the project's key. (Decided by decision 1:
     the scope change is an edge case, so the dashboard falls back to private; the old team
     conversation keeps the audience it was written for.)
   - When it moves back to Project, its team conversation is its chat again (decision 1: the
     natural scope gets the team chat).
   - When it moves from Project to Only me, decision 16 applies the same rule.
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
   not a team member and gets private chats (Decided by decision 1). To a person who is not a team
   member, a team conversation answers a read by id, or a message sent to it, as a conversation
   that does not exist, unless decision 7 shows it to them as closed. Which permissions the team
   key holds is still open: see question 1.
7. **Losing membership closes team conversations, and keeps private ones.** Someone who stops
   being a team member sees the team conversations they wrote in as closed, with no messages
   shown, and can still start private conversations. Team conversations they never wrote in do
   not show at all.
   - **Open risk: forks, copies and hand-saved insights defeat closing.** A conversation can be
     forked today (`forkConversation` in `modules/langy/contract/src/langy.trpc.ts`, `forkById`
     in `langy.api.ts`), and this record does not say who may fork a team conversation or who
     reads the fork. A fork into a private conversation, an insight saved by hand from a team
     conversation (insight ADR-006, decision 2: it stays its saver's) or that insight's Copy
     action keeps team content with one person after this decision closes the conversation to
     them. While sharing exists, a fork could also be shared, which decision 3 refuses for the
     team conversation itself. Proposed limit: a team conversation cannot be forked, and no
     insight can be saved by hand from one into a personal feed. Text a person copies out by
     hand cannot be stopped. Waits for the product owner's sign-off (question 9).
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

   - Any current team member posts in a team conversation, not only its starter, asked live on
     every send (decision 6). A turn already admitted finishes on the scope's key if its author
     loses membership; their next send, read or stop is refused as a conversation that does not
     exist.
   - **Decided: a team conversation is a team channel; every current member holds full
     permission in it**, save commands on a connected folder (below). Any member may stop any
     running turn and answer any of its cards, a confirmation card's click included, whoever sent
     the turn. A former member's messages keep their author's name. A private conversation's turn
     is stopped, and its cards answered, by its owner only (decided 2026-12-14 and 2026-12-17).
   - Stop asks the caller's membership like a send: team Langy off, a member confirmed removed, or
     a membership check that fails or does not answer within 3 seconds refuses the stop as a
     conversation that does not exist, the turn's own sender included. A stuck membership service
     must not hang Stop (decided 2026-12-17).
   - **Assumed:** for decision 7, "wrote in" means "started" until a conversation records who
     posted in it. It waits for the product owner's sign-off (langwatch/tasks#1420).
   - **Decided:** in a team conversation, a turn's web push goes to the member who sent that turn,
     not the conversation's starter; a private conversation's push still goes to its owner. If who
     sent the turn is no longer known, the push goes to nobody rather than to the starter
     (decided 2026-12-17).
   - Command permissions on a connected folder are approved only by that folder's owner, and their
     push goes to that owner (decided 2026-12-17).
   - **Messages queue on the server while Langy is busy.** A member's post that finds a turn
     running is recorded as queued (`member_message_queued`, a turn with the status `queued`)
     instead of being refused. The conversation's process manager keeps the queued turns' ids,
     oldest first, and starts the oldest when the running turn ends (answered, failed or
     stopped), or at once when nothing is running as the post lands. Each queued turn starts as
     its own author, and membership is asked again at that moment: an author who has left, or
     a conversation they may no longer write in, drops the turn (`queued_message_dropped`, the
     status `dropped`) and the next one starts. Archiving the conversation clears the queue. A
     newer post waits behind older queued ones. Writing `queued` waits for team Langy's flag
     (decision 17): while it is off, a busy conversation still refuses the post. The server queue
     also sits behind its own release flag, `release_langy_member_post_enabled`, off by default
     and turned on only after every pod reads the `queued` and `dropped` statuses. The panel's own
     queue (`modules/langy/specs/langy-queue-while-busy.feature`) stays in the browser; the
     server queue is `modules/langy/specs/langy-post-as-member.feature`.

10. **The panel opens on team.** In a scope that has team conversations, Langy opens on the
    scope's latest team conversation, marked Team with its members' faces. New chat offers a team
    conversation first and a private one second. Recent chats lists a Team group (schedule
    conversations included) and a Private group. A personal project shows no Team group and no
    chooser.
    **Decided (product owner, 14 Dec 2026, in the team channel):** a conversation started from a
    page, a board or the command bar (a question, a draft a page wrote, a chat about a board)
    starts private, even where team is on offer, until the product owner rules on
    langwatch/tasks#1419. New chat still offers team first, and the panel still opens on team.

    **Assumed interface defaults:** the panel ships seven small choices no product owner has
    ruled on. They await the product owner's sign-off under langwatch/tasks#1422, and the
    tab-or-day opening rule under langwatch/tasks#1416.
    - A reload keeps the chat that was open.
    - Closed rows in Recent chats have no rename or delete.
    - Empty groups in Recent chats are hidden.
    - No Team marker or New chat menu shows before team access has answered.
    - A former member sees the closed team chats they started under a Team group.
    - A scheduled run in a team chat keeps its unattended key.
    - Langy opens the latest team chat over a person's own pick once per tab session, per local
      day, after sign-out, and on a reload after moving project (langwatch/tasks#1416).

11. **Lite members get private Langy only.** Lite members, who hold no Langy permission today
    (`modules/authz/contract/src/roles.ts`), may chat privately with Langy and never read or join
    team conversations. One they wrote in before becoming a lite member shows as closed, by title
    only (decision 7). Viewers stay as they are (Assumed).
12. **Decided: remove shared chats completely, no migration** (product owner, 2026-12-11: "shared
    chats are removed"). The product owner reports that nobody uses today's shared chats, so they
    are not turned into team chats: the flag and the sharing it grants are removed, and a
    conversation that was shared becomes its owner's private conversation. The removal is built
    once a second product owner confirms it (question 2). Until then, shared chats keep working as
    they do today, their scenarios stay in force, and the removal's scenarios carry
    `@pending-signoff`.
13. **Decided: personal coding agents and dashboards inherit the person's full permissions**
    (product owner, 2026-12-11; amends [ADR-047](./047-langy-foundations.md) §B for the turns
    named here).
    - A personal coding agent's turn (in the person's personal project, decision 2), a private
      chat on a dashboard (an Organization or an Only me board, decision 4) and a personal
      schedule's run (decision 15 and insight ADR-004, amendment 2026-12-11) act with every
      permission the person holds, in every project they hold it in.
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
    - **An Organization dashboard's chat is private** (decision 4), so it acts with the person's
      permissions in every project they hold them in, not only in the projects the board reads.
      The board's projects are only where it starts. A board whose scope moves higher gets the
      same from its next question.
    - **Proposed: every private chat, and limits on where one project's data can go** (this
      record and its security review, 2026-12-11). They widen and narrow the owner's answer, so
      they wait for the product owner's sign-off. Until then the owner's rule stands: the turns
      above run with the person's full permissions and none of these limits, and every other
      private turn keeps ADR-047 §B's key, narrowed to one project.
      - _Every private chat._ A private conversation's turn in any project would act with the
        person's full permissions too, as the turns above do.
      - A turn whose key spans projects can read project B and sit in a conversation of project
        A. Each limit below keeps B's data from reaching A's members one way:
        - _Verbatim traces._ Today a turn is forwarded verbatim as a trace into its
          conversation's project, on the conversation's key ("Forwarded traces land in the
          customer's project", `specs/langy/langy-otel-tracing.feature`), where every member
          with `traces:view` reads it, people with no access to B included. Limit: a private
          turn's trace stays in the person's own scope. It goes to the person's personal project,
          which only they read, and never to the project the conversation sits in. A personal
          schedule's run and an Organization dashboard's chat follow the same rule.
        - _Sharing._ Sharing keeps working until its removal is built (decision 12), so an owner
          could share a conversation holding B's data with A, and the shared-only LWQL view would
          return it. Limit: a private conversation in which a turn read a project other than its
          own cannot be shared. The request is refused and the conversation stays unshared.
        - _The team lookup._ Decision 5's lookup lets a private turn read a team conversation.
          With a key that spans projects, a lookup asked against the wrong project would show one
          project's team content to someone who is not on that team. Limit: the team lookup tool
          runs on team turns only, and a team turn uses it within its own scope. A private turn
          has no lookup tool, so it never reads a team conversation. Decision 5 stays in force
          until the sign-off.
        - _Writes from an unwatched run: a personal schedule's run only reads._ A personal
          schedule's run reads trace text with nobody watching, and under the owner's rule it
          could write anything its person can, in any project. Limit: its key holds the
          unattended view allowlist (`modules/langy/specs/langy-unattended-turn.feature`), drawn
          from the person's permissions, and trace ingest, and nothing else, and every later turn
          in its conversation keeps that key (insight ADR-004, "Langy only reads"). A change it
          finds is made in a new conversation its person starts, as with an unattended run today.
    - **Open risks of this decision, not decided:**
      - _Trace ingest writes into any project the key spans._ Insight ADR-004 ("Langy only
        reads") and `langy-unattended-turn.feature` say trace ingest asks only the project and
        the permission, so a key cannot be held to its own run's trace, and they bound the harm
        to one project: "a steered run could at most add a trace to that project". A personal
        schedule's key spans its person's projects, so that bound does not hold for it, and this
        record contradicts both if it calls a read-only personal run write-free. Even under the
        read-only limit above, the key holds `traces:create` in each project the person holds it
        in: an instruction planted in project B's trace text could add a trace to project A,
        where A's members read it. Proposed limit: a personal schedule's key holds trace
        ingest for the person's personal project only, where its trace goes. `mintRunKey` takes
        one project today, and whether one key can read many projects and ingest into one is not
        established.
      - _Planted text steers interactive private turns too, not only unwatched runs._ A private
        turn reads trace text the customer's end users wrote, and under this decision it holds
        the person's writes in every project. The person watching the stream is not a gate: an
        instruction planted in project B can make the turn write B's data into a dashboard,
        dataset, prompt or annotation in project A, which A's members then read. The limits above
        do not touch this, and decision 18 covers project schedules only. The options are
        question 8.
14. **Proposed: a team conversation connects no local folder.** A local
    folder (`specs/langy/langy-local-permissions.feature`) sits on one person's machine, and its
    permission cards answer to that person. A team conversation has no owner and any team member
    drives its turns, so it holds no folder. This draws on decision 1's principle, but whose
    machine a teammate's turn may act on is not one of the edge cases decision 1 names, so it waits
    for the product owner's sign-off:
    - a request to connect a folder to a team conversation is refused, and a private conversation
      is offered instead;
    - a team turn, a project schedule's run included, never opens a folder request, runs a folder
      call or raises a permission card, and nobody answers a card through a team conversation;
    - a key minted for a team turn never names a folder;
    - a folder connects to a private conversation only, and answers to that conversation's owner
      as it does today.
15. **Decided: a schedule on a dashboard follows the dashboard's scope, as its chat does**
    (product owner, 2026-12-11: "Schedules run at full project access in their own scope", with
    decisions 1 and 4; insight ADR-004, amendment 2026-12-11). Daily insights on a Project board
    is a project schedule: it runs on the project's team key, with full project access in its own
    scope (decision 18 proposes narrowing its run to reads), and files to the team feed. On a
    board at a higher scope it is a personal schedule of the person who turns it on: it runs under
    decision 13 and files to their personal feed. A project schedule has no owner, so when its
    board's scope moves higher the project schedule stops, and whoever turns Daily insights on
    again gets a personal schedule of their own (Decided by decision 1: the scope change is an
    edge case, so new work goes private). A project schedule whose board moves to Only me stops
    too (decision 16).
    - **Concrete (2026-12-19): a module starts a project schedule's turn as the team.**
      `LangyApi.startUnattendedTurn` takes `actor: { kind: "team" }` with `visibility: "team"`
      beside the person form. The turn carries no person: its session, conversation owner and
      message author are `system:langy-team`, and nobody's membership is asked. It needs Langy and
      `release_langy_team_enabled` on for the project, and its own rollout flag,
      `release_langy_team_unattended_turn_enabled`; any of them off, or a project that holds no
      team conversation, refuses it with `langy_unattended_team_unavailable` (Langy off:
      `langy_unattended_no_langy_access`) before anything is claimed. It always runs on the team
      key, even under the unattended ceiling that keeps a person's run on the read-only key, and
      never on a person's key. Until decision 18 is signed off that key may write in its project;
      the turn still gets no GitHub token and no folder. Its accepted event records the caller's
      idempotency key and the evaluation whose cost cap it counts against (`teamRun`); its settle
      is the existing `agent_responded` or `agent_response_failed`. Trace and evaluation ids reach
      its prompt as the panel's page chips do. An optional `source` rides `teamRun` into the turn's
      fold; a tool handler reads it with `findTurnSource`, and the settlement echoes `teamRun`.
    - **Proposed: an Only me board's schedule is personal.** A board visible only to its author
      gets a personal schedule of that author, run under decision 13, and its findings go to the
      author's personal feed, never the team feed. Until it is signed off, what Daily insights
      does on an Only me board under team Langy is not decided. No project schedule can read the
      board, since the team key reads it as deleted (decision 8).
16. **Decided: a Project dashboard moved to Only me goes private** (Decided by decision 1: the
    scope change is an edge case; applied as decision 4 applies it to a move higher).
    - Asking Langy from the board opens a private chat from then on (decision 4: an Only me
      dashboard has private chats only). Its team conversation stays with the project's team,
      keeps the audience it was written for, and takes no new message from the dashboard.
    - Its project schedule stops and runs no more. A run already under way files nothing: the
      gate asked again before filing (insight ADR-004) reads the board on the team key, which
      reads an Only me board as deleted (decision 8). Turning Daily insights on again is decision
      15's Only me case, which is Proposed.
    - It stops feeding the team feed: nothing about the board is filed there after the move.
    - What the scope's team Langy learnt about the board while it was at Project scope stays in
      the team's saved session (ADR-233), since the team could see the board then. From the move
      on, the team key reads the board as deleted, so nothing newer reaches the team.
    - When it moves back to Project, its team conversation is its chat again (decision 4).
17. **Decided: team Langy has its own flag, on by default, kept as a system kill switch**
    (product owner, 2026-12-14). Team Langy is on wherever Langy is on. Switching its flag off
    for an install, an organisation or a project restores the private-only behaviour and hides
    team Langy's data, deleting none. An install switches it off with
    `RELEASE_LANGY_TEAM_ENABLED=0`; an organisation or a project, with a targeting rule on
    `release_langy_team_enabled`. A targeting rule on a single user or email is _not_ supported,
    since it would split one team's answer (decision 6). Fail-closed: while its stored settings
    can't be read, the kill switch answers off, so team Langy is off until they can be read again.
    The install-wide env override still wins. While the flag is off, team Langy's surfaces are as
    they are today: no Team marker, no New chat chooser, no Team group in Recent chats, and Daily
    insights on any board is today's per-person schedule, filing to the person's own inbox.
    Whether decisions 12 and 13 also wait for this flag is not decided (question 10). Hidden, not
    deleted, keeps the switch safe: nobody loses work to a flag change, and nothing the team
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
18. **Proposed: a project schedule's unattended run only reads, and a change needs a turn a person
    starts** (security review, 2026-12-11). It narrows the product owner's answer, so it waits for
    the product owner's sign-off. A run reads trace text nobody vetted, and the customer's own end
    users write part of it; they are members of nothing. So a project schedule's run would keep
    insight ADR-004's read-only guard ("Langy only reads"): its key would hold the unattended view
    allowlist (`modules/langy/specs/langy-unattended-turn.feature`), drawn from the team key's
    permissions, and trace ingest in its project, and nothing else. Ingest cannot be held to the
    run's own trace, so a steered run could still add a trace to its project, as ADR-004 says. A
    personal schedule's run is decision 13's proposed read-only limit, not this decision.
    - What a run would change, for example a broken graph it notices, it would offer as a button
      on its card. The change would be made in the team turn that a team member's press starts,
      on the team key, with the choice posted under their name. This narrows the product owner's
      answer, "Schedules run at full project access in their own scope": the change still
      happens, once a person has asked for it. Until the product owner signs it off, the owner's
      rule stands: a project schedule's run may write in its own scope.
    - **A shared session carries a planted instruction forward.** ADR-004's rule that every later
      turn in a run's conversation keeps the run's limits rested on that conversation having a
      history of its own. Every team conversation of a scope shares one saved session (ADR-233),
      so trace text that a run, or any team turn, read is in the history of every later team turn,
      and compaction can carry it forward. A later team turn runs on the write-capable team key
      and could act on it. This holds whether or not this decision is signed off; the decision
      only keeps unattended runs from acting on it. What bounds a team turn is the team key's
      write set inside its project. Scenarios check that Langy does not follow a planted
      instruction; that is a check on the model, not a gate.

19. **Proposed: a schedule's conversation is a team conversation, and a member's turn in it runs
    as any team turn.** A project schedule's runs continue one conversation (insight ADR-005 D1),
    team in a scope that holds team conversations, marked as a run. Its team members post into it,
    for example from an insight card's Fix it button, and their turn runs on the scope's team key
    with full team permissions, as any team turn (decisions 8 and 9). This replaces insight
    ADR-004's rule that every later turn in a run conversation keeps the run's read-only limits,
    for team run conversations only: a private run conversation keeps that rule. The run itself
    still only reads where decision 18 is signed off. The cost is decision 18's planted
    instruction: a member's turn in a run's conversation has the run's trace text in its history
    and acts on the write-capable team key; what bounds it is the team key's write set, as for any
    team turn that shares the scope's session. It waits for the product owner's sign-off.

20. **A turn's cost is summed from the gateway's priced calls.** The Langy relay stamps
    `X-LangWatch-Metadata` with `langy_conversation_id` and `langy_turn_id` on every model call
    of a turn, merged over the worker's own keys; a turn the worker names is replaced. The
    gateway echoes it onto the call's spend record, priced once on the control plane. Langy's
    `langyTurnCost` peer subscriber on `lw.gateway.spend.confirmed` checks the turn is the
    spend's project's own and records one `turn_cost_recorded` per gateway request, keyed on that
    request. The turn fold sums them into `Cost` and skips a request it already counted, so a
    redelivered call counts once and no writer reads a running total. A module reads it with
    `LangyApi.findTurnCost`: one `{ costUsd, callCount }`, or none before a call is priced.
    A failed call's partial cost is not counted yet. Spec:
    `modules/langy/specs/langy-turn-cost.feature`.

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
team-key read found, which insight ADR-006 decision 10 proposes to accept.) The cost is that some edge cases
lose the shared memory of a team chat. That is the cheaper mistake, and a later
decision can widen a case once it is understood.

One Langy per scope gives the team one memory of the project. It also means a team member reads
what Langy learnt from conversations they did not take part in, which is the point of a team
chat. Keeping private Langy apart, and looking up team chats live rather than copying them,
stops private Langy fetching team content for a person once their access ends. Answers already
given in a private chat are open question 5.

Running personal coding agents, dashboard chats and personal schedules on the person's full
permissions (decision 13, Decided) makes private Langy as capable as its person, which is what a
person expects of their own coding agent or Organization board. The cost is reach: a leaked
private key, or an instruction planted in trace text that the turn reads, watched or not, can now
do anything the person can do in any project, not only in one (questions 3 and 8). Decision 13's
proposed limits keep what such a turn read in another project out of the conversation's project
(its trace, sharing and the team lookup) and keep a personal schedule's run to reads; even then,
its trace ingest reaches every project its key spans unless that is limited too. Team turns keep
their project bound, but only as a scope: inside the project a team turn can do whatever the team
key can, and that set is not chosen yet (question 1).

Keeping project schedule runs read-only (decision 18, Proposed) would cost a step: a fix a run
finds waits for a team member to press it. In return nothing an outsider plants in a trace is acted on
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

- Conversations gain a scope and a visibility, written by new events; a kill switch, on by
  default, turns them off (decision 17). The membership check is one Langy service asking the
  authz `*Api`; nothing about membership is stored.
- Every read path that knows its reader filters team conversations by membership: the list, the
  detail and live updates (`conversation-update-visibility.ts`).
- LWQL's Postgres views name no reader (the same file says so of Only me boards: "A query names
  no reader", `lwql-postgres-visibility-overrides.rules.ts`), so they cannot ask membership. The
  LWQL routes ask `analytics:view` (`analytics-lwql.trpc.ts`) and the Langy views also
  `langy:view` (`lwql-postgres-view-catalog.rules.ts`), which former team members can still hold;
  lite members would hold both if private Langy reaches them through `langy:view` (decision 11,
  question 7). Langy's own LWQL skills query the views too. So (Proposed, waits for the product
  owner's sign-off):
  - until the removal of shared chats is built, the views stay exactly as today and return shared
    conversations only (`isShared = true`), since shared chats keep working until then (decision
    12). A team conversation can never be marked shared (decision 3), so it is never returned;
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
  team conversation is refused as a conversation that does not exist, and a turn in an existing
  private conversation never asks.
- Decision 13 changes the private key's shape: today it is minted for one project (ADR-047 §B;
  `mintRunKey` takes one `projectId`, `modules/api-key/contract/src/api-key.run-key.ts`). The
  shape is chosen when it is built, and ADR-047 §B is amended with it.
- A folder connection, its requests and its permission cards check that their conversation is
  private (decision 14), as well as that the caller owns it.
- Langy reads a dashboard's scope when a person asks from it, through the dashboard module's
  contract, and a scope change takes effect on the next question.
- Once a second product owner confirms decision 12, its removal deletes, with no data migration:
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
- Scenarios that state a Proposed or Assumed decision of this record, or decision 12's removal
  before its confirmation, carry the tag `@pending-signoff`, each with its own comment naming the
  decision: they state behaviour that waits for the product owner's sign-off. At sign-off the tag
  is removed (the scenarios then bind like any other); if the decision is rejected, the scenarios
  are deleted.
  The tags are independent: `@pending-signoff` marks any scenario that states an Assumed or
  Proposed decision, bound or not; `@unimplemented` marks only behaviour the code does not have.
- The team-feed feature file sits in the feature-parity exemption lists (`check-feature-parity.ts`
  and `tools/featureparity/lists.go`) until its first scenario binds; none of its rules is
  delivered before then. The team-conversation file already binds scenarios.
- Archiving a team conversation is out of scope for now: no one archives it, and it comes with
  team moderation later.

### Open questions

1. **What "full access" means under custom roles.** Assumed: the person holds every permission
   the scope's team key holds, checked live; anyone else gets private chats (decision 1). The
   team key's permission set is not chosen yet, and a product owner has not confirmed the
   assumption.
2. **Shared chats.** Decision 12 is Decided; its removal is built once a second product owner
   confirms it.
3. **Should a personal schedule's key be limited to its board's scope?** Under decision 13 a
   personal schedule, including one on a board above Project scope (or on an Only me board, if
   decision 15's Only me case is signed off), acts with every permission its person holds, in
   every project they hold it in (decision 15; insight ADR-004, amendment 2026-12-11). A planted
   instruction in trace text could then reach anything that person can write, in any project,
   unless decision 13's read-only limit is signed off too, and even then its trace ingest reaches
   every project the key spans. Even read-only, the run reads far more than its board needs.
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
   proposed trace limit does not cover (every private turn, until it is signed off). Decisions 3
   and 7 speak of the conversation, not of its trace.
7. **How do lite members get private Langy (decision 11)?** If it is through `langy:view`, they
   also pass the gate of LWQL's Langy views, which return shared conversations until decision
   12's removal is built.
8. **What bounds a private turn's writes after it reads planted text?** Decision 13's open risk:
   a turn on the person's full permissions can be steered by trace text to write in any project
   the person can. Options: a write in a project other than the conversation's needs the
   person's confirmation, or a private turn writes only in the conversation's own project.
   Neither is proposed yet.
9. **Who may fork or copy out of a team conversation?** Decision 7's open risk. Decision 7
   proposes that a team conversation cannot be forked and that no insight is saved by hand from
   one; the alternative is that a fork or a hand-saved insight stays team-scoped and closes with
   the team conversation.
10. **Which flag gates decisions 12 and 13?** Decision 17 keeps team Langy's flag as a kill
    switch. Whether removing sharing and the full-permission private key wait for the same flag is
    not decided.

## References

- Related ADRs: [ADR-046](./046-event-sourced-langy-conversations.md) (conversation events,
  the metadata event that carries sharing), [ADR-047](./047-langy-foundations.md) (caller-scoped
  session key, amended by decision 13), [ADR-233](./233-one-saved-langy-session-per-scope.md) (runtime), insight
  [ADR-006](../../../modules/insight/adrs/006-team-feed.md) (team feed),
  insight [ADR-004](../../../modules/insight/adrs/004-daily-run.md) (schedules),
  [ADR-201](./201-braids-show-matching-spans-in-another-projects-traces.md) (Braids).
- Specs: `specs/langy/team-conversation.feature`, `specs/langy/team-feed.feature`,
  `specs/langy/langy-local-permissions.feature` (folders, decision 14).
