Feature: Unattended Langy turns
  A module may start a Langy turn for a person who is not at the keyboard, such as a
  scheduled insights run. The turn acts as that person, with the permissions they hold
  when it starts, and it can only read: its key holds a short allowlist of view permissions,
  trace ingest so the run's own turn shows as a trace, and no GitHub token. Its conversation is
  marked as a run and never notifies anyone: a new one by default, or the schedule's own
  conversation, which every run of that schedule continues (insight ADR-005 D1). Every later
  turn in a private run conversation keeps the same limits: its history holds trace text nobody
  vetted. To go on with full powers the person starts a new conversation. A member's turn in a
  team run conversation runs as any team turn (proposed in ADR-232 decision 19).

  Rule: An unattended turn only reads

    # Insight ADR-004's 2026-12-11 amendment gives project schedule runs write permissions, and
    # ADR-232 decision 13 gives personal ones their person's full permissions (rules below).
    # ADR-232 decisions 18 and 13 propose keeping project and personal schedule runs to these
    # read-only rules instead; both wait for the product owner's sign-off.
    @unit
    Scenario: An unattended turn's key holds view permissions only
      Given a person who may view, update and delete in a project
      When an unattended turn is started for them
      Then the key the worker gets holds the view permissions a board read needs, of those they hold
      And it holds trace ingest, so the relay can send the run's turn as a trace
      And it holds no other permission whose action is not view

    @unit
    Scenario: The unattended allowlist is pinned to what a board read needs
      Given the permissions an unattended key may ask for
      When the list is read
      Then it is exactly analytics, traces, cost, evaluations, scenarios, annotations, experiments, prompts and gatewayUsage view, and traces create
      And it holds no team, organization, project, audit log, dataset or secret permission

    # Ingest asks only the project and the permission, so "its own trace only" cannot be expressed.
    @unit
    Scenario: An unattended key may send its run's trace and write nothing else
      Given the permissions an unattended key may ask for
      When the actions that are not view are read
      Then the only one is traces create
      And trace update, delete and share, and any prompt or dataset write, are left out

    @unit
    Scenario: An unattended key holds only what reading a board needs
      Given a person who holds every permission in a project
      When a chat key and an unattended key are minted for them
      Then the unattended key holds the allowlist and nothing else
      And the chat key holds project, team, dataset and trigger views the unattended key does not

    @unit
    Scenario: An unattended key never carries more than the person holds
      Given a person who may view traces but not cost in a project
      When an unattended key is minted for them
      Then the key holds traces:view and no cost permission

    # A door reads a key a person owns as that person, so a board read sees what they see.
    @unit
    Scenario: An unattended key is owned by the person it is minted for
      Given a person who may view in a project
      When an unattended key is minted for them
      Then the key names that person as its owner and its creator
      And it is a Langy session key, never a key no person owns

    @unit
    Scenario: An unattended turn asks for no GitHub token
      Given a project with GitHub connected
      When an unattended turn is started for a person
      Then no GitHub token is asked for
      And the worker's credentials hold none

    @unit
    Scenario: An unattended turn never borrows a running worker's key
      Given a worker that answers as already running for the conversation
      When an unattended turn is started
      Then a read-only key is still minted for the turn
      And the turn's handoff carries that key

    @unit
    Scenario: An unattended turn holds its key under the run and releases it on revoke
      When an unattended turn is started
      Then its key is minted held under a name from the person and the run's idempotency key
      And a retry whose brief changed holds the same key
      And revoking it after an abandoned turn releases the held entry by that id
      And a reply in a run conversation holds no key

    @unit
    Scenario: A held key's refusal reaches the caller with the pace it asked for
      Given the held key's grants have not landed
      When an unattended turn is started
      Then it fails with "authz_grant_not_confirmed" carrying retryAfterMs

    @unit
    Scenario: A chat turn keeps the full ceiling and its GitHub token
      Given a project with GitHub connected
      When a person sends a chat turn
      Then the key is minted with every permission Langy may hold for them
      And the worker's credentials hold the GitHub token

  Rule: An unattended turn acts as the person, as they are now

    @unit
    Scenario: A person who no longer exists is refused an unattended turn
      Given a user id no user has
      When an unattended turn is started for it
      Then it is refused with langy_unattended_actor_missing
      And no turn is started

    @unit
    Scenario: A deactivated person is refused an unattended turn
      Given a person whose account was deactivated
      When an unattended turn is started for them
      Then it is refused with langy_unattended_actor_deactivated
      And no turn is counted or started

    @unit
    Scenario: A person without Langy access is refused an unattended turn
      Given a person Langy is not released to in the project
      When an unattended turn is started for them
      Then it is refused with langy_unattended_no_langy_access
      And no turn is started

    @unit
    Scenario: A person with no permission in the project is refused
      Given a person who holds no permission Langy may read with in the project
      When an unattended turn is started for them
      Then it is refused with langy_insufficient_scope
      And no conversation is started and nothing is sent to a worker

    @unit
    Scenario: A member whose role was removed gets no unattended key
      Given a member with the viewer role on a project
      And an unattended key minted for them holds view permissions only
      When their role is removed
      Then a new unattended key is refused for them
      And the key minted before is refused by the owner ceiling

    @unit
    Scenario: An aggregate project takes no unattended turn
      Given an aggregate project
      When an unattended turn is started in it
      Then it is refused with aggregate_project_is_read_only
      And no turn is claimed

  Rule: A run conversation is the person's own, and quiet

    @unit
    Scenario: An unattended turn starts a new conversation marked as a run
      Given a person with Langy access
      When an unattended turn is started for them with a title
      Then a new conversation is started for them with that title
      And the conversation's origin is run

    @unit
    Scenario: A run conversation keeps the title it was started with
      Given a run conversation started with a title
      When its first turn completes
      Then no title is generated for it

    @unit
    Scenario: A conversation started before origins existed is interactive
      Given a conversation started event stored without an origin
      When the event is folded
      Then the conversation's origin is interactive

    @unit
    Scenario: A run conversation shows in the person's history as a run
      Given a run conversation and a chat conversation of the same person
      When their conversations are listed
      Then the run conversation is listed with the origin run
      And the chat conversation with the origin interactive

    @unit
    Scenario: A finished run conversation sends no push notification
      Given a person who turned Langy notifications on
      When a long turn completes in a run conversation
      Then no push is requested
      And a long turn that completes in a chat conversation still requests one

    @integration
    Scenario: A run conversation is listed in the person's history
      Given an unattended turn started for a member
      When the member lists their conversations
      Then the run conversation is listed, with origin run

  Rule: A run may continue its schedule's conversation

    @unit
    Scenario: An unattended turn given its schedule's conversation continues it
      Given a run conversation the schedule's earlier run started
      When an unattended turn is started with that conversation
      Then the turn is posted into that conversation
      And no new conversation is started

    @unit
    Scenario: A continued run keeps its conversation's title and origin
      Given a run conversation started with a title
      When a later unattended turn continues it with another title
      Then no conversation_started is recorded again
      And the conversation keeps its first title and the origin run

    @unit
    Scenario: An unattended turn given a conversation that is not a run is refused
      Given a conversation the person started in the panel
      When an unattended turn is started with that conversation
      Then it is refused with langy_unattended_not_a_run
      And no turn is started

    @unit
    Scenario: An unattended turn given a run of another visibility is refused
      Given a private run conversation
      When an unattended turn is started with it as team
      Then it is refused with langy_unattended_not_a_run

    @unit
    Scenario: An unattended turn given an archived or missing conversation is refused as gone
      Given an archived run conversation, and a conversation id no conversation has
      When an unattended turn is started with either
      Then it is refused with langy_conversation_gone
      And no new conversation is started

    @unit
    Scenario: An unattended turn given a busy conversation is refused as busy
      Given a run conversation whose turn is running
      When an unattended turn is started with it
      Then it is refused with langy_turn_in_progress, so the schedule retries
      And nothing is queued

    @unit
    Scenario: A team run while team Langy is off is refused
      Given a project where team Langy is off
      When an unattended turn is started as team
      Then it is refused with langy_unattended_team_unavailable
      And no turn is started

  Rule: Every turn in a run conversation keeps the unattended limits

    @unit
    Scenario: A reply in a run conversation keeps the unattended ceiling
      Given a run conversation of a person, in a project with GitHub connected
      When the person sends a chat turn in it
      Then the key is minted from the unattended allowlist
      And no GitHub token is asked for and the worker's credentials hold none

    @unit
    Scenario: A reply in a run conversation never borrows a running worker's key
      Given a run conversation whose worker answers as already running
      When the person sends a chat turn in it
      Then a key of its own is still minted for the turn
      And the turn's handoff carries that key

    @unit
    Scenario: Opening a run conversation warms a worker with the unattended ceiling
      Given a person who opens a run conversation, in a project with GitHub connected
      When its worker is warmed
      Then the worker's key is minted from the unattended allowlist
      And it holds no GitHub token

    @unit
    Scenario: A person continues with full powers in a new conversation
      Given a person with a run conversation, in a project with GitHub connected
      When they send a chat turn in a new conversation
      Then the key is minted with every permission Langy may hold for them
      And the worker's credentials hold the GitHub token

    @unit
    Scenario: A fork of a run conversation is a run conversation
      Given a run conversation and a chat conversation
      When each is forked
      Then the fork of the run has the origin run, so its turns keep the unattended limits
      And the fork of the chat has the origin interactive

    @unit
    Scenario: A turn in a run conversation is offered no UI action
      Given a project with UI actions released
      When an unattended turn is started, or a reply is sent in a run conversation
      Then the turn's prompt offers no UI action
      And a chat turn in another conversation is still offered them

    @unit
    Scenario: A UI action sent from a run conversation is refused
      Given a run conversation with a turn in flight
      When its worker sends a UI action
      Then it is refused with langy_ui_run_conversation
      And nothing is published to a page or run on the backend

    @unit
    Scenario: A turn in a run conversation is not copied to the operator's mirror
      Given a project whose turns are mirrored with their content
      When an unattended turn is started, or a reply is sent in a run conversation
      Then the worker's credentials carry the mirror tier skip
      And a chat turn in another conversation keeps the tier content

  Rule: Unattended turns have their own window

    @unit
    Scenario: A retried unattended turn is counted once
      Given an unattended turn that was already started
      When the same turn is started again with the same key and words
      Then the same turn is answered
      And the window counts nothing for it

    @unit
    Scenario: Unattended turns are counted apart from chat turns
      Given a project whose unattended turns reached their window
      When another unattended turn is started
      Then it is refused with langy_turns_rate_limited
      And a chat turn in the same project still starts

    @unit
    Scenario: A caller can start an unattended turn outside the window
      Given a project whose unattended turns reached their window
      When an unattended turn is started that its caller marks as not counted
      Then it starts, and the window counts nothing for it

  Rule: The settled answer is handed back whole

    @unit
    Scenario: A settled turn answers its message id and parts
      Given a turn that completed with an answer
      When a caller waits for the turn to settle
      Then the settlement carries the answer's message id and its parts beside its text

    # A run waits in the process that folds the conversation, never in the one that sends.
    @unit
    Scenario: A wait in the process that folds the conversation reads its own event log
      Given a process that folds langy conversations
      When a turn's answer is recorded in the conversation's event log
      Then a wait for that turn in the same process reads the answer from that log

    @unit
    Scenario: A process that only sends reads an empty tail and never asks its event store
      Given a process that only sends langy commands, whose event store refuses reads
      When a conversation's events are read there
      Then the tail is empty
      And the event store is never asked

  # Team Langy (modules/insight/adrs/004-daily-run.md, amendment 2026-12-11). The read-only rules
  # above describe today's per-person runs. A project schedule's turn is a team turn that may
  # write in its own scope (ADR-232 decision 15): a module starts it as the team, with no person
  # in it, behind release_langy_team_unattended_turn_enabled.
  Rule: A project schedule's turn is a team turn that may write in its scope

    @unit
    Scenario: A project schedule's turn runs on the scope's team key
      Given a project schedule in an LLM Ops project
      When its turn is started as the team
      Then the key the worker gets is the project's team key, minted on the team's answer
      And no person's key is minted for it
      And no person is asked whether they are on the team

    @unit
    Scenario: A team turn has no person in it
      Given team Langy and team turns are on for the project
      When a module starts a turn as the team
      Then the turn's session names the team, never a person
      And no person is looked up for it

    @unit
    Scenario: A team turn's conversation and message are recorded as the team
      Given a project schedule that has never run
      When its turn is started as the team
      Then its new conversation and its message are recorded under the team, not a person
      And the conversation is marked as a run

    # Proposed in ADR-232, decision 18 (security review): narrows the product owner's answer and
    # waits for the product owner's sign-off. Until then, the scenario above holds.
    @unit @unimplemented @pending-signoff
    Scenario: A project schedule's turn holds only the unattended allowlist of the team key
      Given a project schedule in an LLM Ops project
      When its turn is started
      Then the key the worker gets holds the unattended allowlist of the permissions the team key holds
      And it holds no other permission whose action is not view, beyond ingest of its own trace

    @unit
    Scenario: A project schedule's turn is posted into its schedule's team conversation
      Given a project schedule with a team conversation
      When its turn is started as the team
      Then the turn is posted into that conversation
      And no new conversation is started

    @unit
    Scenario: A project schedule's first turn starts its team conversation
      Given a project schedule that has never run
      When its turn is started as the team
      Then a new team conversation is asked for, marked as a run

    @unit
    Scenario: A team turn names its traces and evaluations to Langy
      Given a team turn started with trace ids and evaluation ids
      When the turn is started
      Then its prompt context names each trace and each evaluation by id, as the panel's chips do

    @unit
    Scenario: A team turn records its caller's key and cost cap on its accepted event
      Given a team turn started with an idempotency key and an evaluation's cost attribution
      When the turn is accepted
      Then its accepted event carries the idempotency key and the evaluation monitor it counts against

    @unit
    Scenario: A team turn records its source on its accepted event
      Given a team turn started with a source naming what triggered it
      When the turn is accepted
      Then its accepted event carries the source beside the idempotency key
      And a team turn started without a source carries none

    @unit
    Scenario: A tool handler reads a team turn's source while the turn runs
      Given a team turn accepted with a source
      When a server-side tool handler of that turn asks for the turn's source
      Then it gets the source from the turn's fold, without the model carrying it
      And a turn started without a source, or not started at all, answers none

    @unit
    Scenario: A team turn's settle echoes its caller's key and source
      Given a team turn accepted with an idempotency key and a source
      When the turn settles, answered or failed
      Then its settlement carries the idempotency key and the source

    @unit
    Scenario: A team turn asks team Langy's release, not a person's membership
      Given team Langy is on for the project's organisation
      When a team turn asks the team gate
      Then the answer is that the team may act, and no membership is asked
      And while team Langy is switched off for the organisation, the answer is no team

    @unit
    Scenario: A team turn is refused while team turns are not released
      Given release_langy_team_unattended_turn_enabled is off for the project
      When a module starts a turn as the team
      Then it is refused with langy_unattended_team_unavailable
      And no turn is started

    @unit
    Scenario: A team turn is refused while team Langy is off
      Given team Langy is switched off for the project
      When a module starts a turn as the team
      Then it is refused with langy_unattended_team_unavailable
      And no turn is started

    @unit
    Scenario: A team turn is refused where Langy is off for the project
      Given Langy is not released in the project
      When a module starts a turn as the team
      Then it is refused with langy_unattended_no_langy_access
      And no turn is started

    @unit
    Scenario: A team turn is refused where its conversation would be private
      Given a personal project, which holds no team conversation
      When a module starts a turn as the team
      Then it is refused with langy_unattended_team_unavailable
      And no team key is minted and no turn is claimed

    @unit @unimplemented
    Scenario: A team member's reply in a schedule's conversation runs on the team key
      Given a project schedule's team conversation
      When a team member replies in it
      Then the turn runs on the project's team key, as any team turn does

    @unit
    Scenario: A project schedule's turn is refused in an aggregate project
      Given an aggregate project
      When a project schedule's turn is started in it as the team
      Then it is refused with aggregate_project_is_read_only

  Rule: A personal schedule's turn uses its person's full permissions

    # Decided in ADR-232, decision 13 (product owner, 2026-12-11; amends ADR-047). Decision 13's
    # proposed read-only limit would replace it at sign-off.
    @unit @unimplemented
    Scenario: A personal schedule's turn uses the person's own full permissions
      Given a person's schedule in their personal project
      When its turn is started
      Then the key holds every permission the person holds at that moment, in every project they hold it in, and no more
      And its conversation is the person's own

    # Proposed in ADR-232, decision 13 (limit: verbatim traces stay in the person's own scope):
    # waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A personal schedule's turn sends its trace to the person's personal project only
      Given a person's schedule on a board at Organization scope
      When its turn is started
      Then its trace is sent to the person's personal project only
