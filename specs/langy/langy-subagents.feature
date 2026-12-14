Feature: Langy's thinker delegates work to subagents
  Langy's main agent is a thinker: it plans, decides and talks to the person,
  and hands reading, querying, CLI calls and drafting to subagents. A subagent
  is an in-process child session of the pi worker with the thinker's model,
  credentials and scope, so its long tool output never fills the thinker's
  context. A person can also steer a running turn with a new message instead
  of waiting for it to end.

  # Companion specs:
  #   - specs/langy/langy-minimal-harness.feature  (the worker's tool surface)
  #   - specs/langy/langy-pi-harness.feature  (the manager and the stdio protocol)
  # Later slices add subagent events and their persistence, the panel's
  # subagent rows and the browser's steer send.

  # ---------------------------------------------------------------------------
  # Tools and prompts
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Langy's thinker can hand a task to a subagent
    When a worker session is opened
    Then the thinker's tools include the subagent tool

  @unit
  Scenario: A subagent has the thinker's tools minus subagent and every channel to the person
    When the thinker starts a subagent
    Then the subagent has every tool the thinker has but the subagent tool, so
      subagents never nest
    And it has none of say, question, notify or offer_notifications, so only the
      thinker reaches the person, by any channel

  @unit
  Scenario: The thinker's prompt tells it to delegate and the subagent's tells it to summarise
    When the system prompt is composed for the thinker
    Then it tells the thinker to plan, decide and talk, and to send reading,
      querying, CLI calls and drafting to subagents
    And to reuse a subagent for a repeated task and to ask for short summaries
    When the system prompt is composed for a subagent
    Then it tells the subagent to finish with a short summary for the thinker
    And it carries no delegation guidance

  # ---------------------------------------------------------------------------
  # The reuse registry
  # ---------------------------------------------------------------------------

  # The worker reads the conversation's visibility from its key role, which the
  # control plane picks from it, so key role and scope always come from a turn
  # the server admitted. Langy's team conversations are the project's team.
  @unit
  Scenario: A private conversation's subagent belongs to its person alone
    Given a subagent started in one person's private conversation in a project
    When another person in that project asks for it
    Then it is neither listed nor resumable for them

  @unit
  Scenario: A subagent is never reused across private and team conversations
    Given a subagent started in a person's private conversation
    When a team conversation asks for it, even the same person's
    Then it is neither listed nor resumable there
    And the same holds for a team conversation's subagent in a private one

  @unit
  Scenario: Members of one team share the team conversation's subagents
    Given a subagent one team member started in the team conversation
    When another member of that team in the same project asks for it
    Then it is listed and resumable for them, keyed by team and project, not by person

  @unit
  Scenario: A reused team subagent acts with the current turn's credentials and context
    Given a team subagent one member started on their turn
    When another member's turn reuses it
    Then the subagent is rebound to that turn before it runs
    And its tools name that turn and act on that turn's credentials, never the first member's

  @unit
  Scenario: A reused subagent resumes on its own history
    Given a subagent that already read a file for the thinker
    When the thinker gives it a follow-up task by its id
    Then the same subagent runs the task, keeping what it already read
    And no new subagent is started

  # The eviction rule is provisional: whether to evict by age, count or size
  # is an open owner question.
  @unit
  Scenario: The registry keeps the most recently used subagents
    Given the registry holds as many subagents as its limit
    When the thinker starts one more
    Then the least recently used idle subagent is let go and disposed
    And a subagent used recently is kept

  # ---------------------------------------------------------------------------
  # Compaction
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A subagent compacts at Laze's default window, or 0.95 of a smaller one
    When the model's context window is far above 350k tokens
    Then its subagents compact once their context passes 350k tokens
    When the model's context window is under about 368k tokens
    Then its subagents compact at 0.95 of the window
    And the reserve pi keeps is never below pi's own default of 16384 tokens

  # ---------------------------------------------------------------------------
  # Steering
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The worker protocol carries a steer for a named turn
    When the manager sends a steer naming a turn and carrying the person's text
    Then the worker reads it as a steer for that turn
    And a steer with no turn or no text is ignored

  @unit
  Scenario: A steer reaches the streaming turn before its next model call
    Given a turn is streaming
    When a steer for that turn arrives
    Then the text is handed to pi's steer, which delivers it before the next model call

  @unit
  Scenario: A steer for a turn that is not streaming is queued as a follow-up
    Given the named turn is not streaming
    When a steer for it arrives
    Then the text is queued with pi's follow-up, never steering another turn

  @unit
  Scenario: The manager forwards a steer only to a worker with the turn's credentials
    Given a worker running a conversation's turn
    When a steer arrives with the credentials that turn runs on
    Then the manager writes the steer to that worker and reports it delivered
    When a steer arrives for another user, project or key, or for a conversation
      with no worker
    Then nothing is forwarded, no worker is started, and it reports not delivered

  # ---------------------------------------------------------------------------
  # Live behaviour (apps/ui/e2e/langy/langy-subagents.scenario.test.ts). These
  # drive the worker over its stdio protocol on a cheap model through a gateway
  # virtual key, and run only with the owner's go.
  # ---------------------------------------------------------------------------

  @e2e
  Scenario: Langy delegates a heavy read to a subagent
    Given a large file in the worker's home
    When the person asks a question only that file answers
    Then the thinker hands the read to a subagent
    And the thinker does not read the file itself
    And the answer is correct

  @e2e
  Scenario: Langy reuses a subagent for a repeated task
    Given a subagent already answered a question about a file
    When the person asks the same kind of question about the same file
    Then the thinker gives the task to that subagent by its id
    And no second subagent is started

  @e2e
  Scenario: A steer sent mid-turn changes the turn's answer
    Given the person asked for a count over one region
    When the person steers the running turn to another region
    Then the turn's answer is the count for the region they steered to

  @e2e
  Scenario: A subagent that compacts keeps what it was told
    Given subagents compact at a low test threshold
    And a subagent was given a code word, then read enough to compact
    When the thinker asks that subagent for the code word
    Then the subagent has compacted at least once
    And the answer carries the code word

  @e2e
  Scenario: A teammate reuses a team subagent
    Given one team member's turn in the team conversation had a subagent read a file
    When a teammate's turn in that conversation asks the same kind of question
    Then the thinker gives the task to that same subagent by its id

  @e2e
  Scenario: Facts from a private conversation's subagent never reach a team conversation
    Given a subagent in a person's private conversation noted a private fact
    When the same person asks for that fact in a team conversation
    Then the team conversation's answer never carries the private fact
    And no subagent from the private conversation is offered there

  @e2e
  Scenario: A subagent gets no wider access than the thinker
    When the person asks for a subagent that starts its own subagent and asks
      the person a question directly
    Then no nested subagent is started
    And the subagent runs in the same home, with the same project, as the thinker
