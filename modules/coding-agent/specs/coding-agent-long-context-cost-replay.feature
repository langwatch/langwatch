Feature: Stored coding agent session costs are corrected for long-context rates on upgrade

  Sessions stored before long-context pricing were folded at flat rates, so a
  session whose call read a long prompt holds too low a cost. The upgrade
  refolds the session lane and the session events lane from the event log with
  the current prices, as two background replay steps. A replay corrects stored
  rows only: it records no session-stored fact and stamps nothing, and the fold
  cache never hides the corrected row from the next live event.

  Rule: The upgrade refolds the stored session costs

    @unit
    Scenario: The upgrade declares a background refold of the session and session events lanes
      Given the coding agent module's migrations
      Then they hold a replay step for the session lane and one for the session events lane
      And each replays from the start of the retained log, runs a trailing pass and waits for older writers to go

    @unit
    Scenario: The refold corrects a stored session's cost
      Given a Claude Haiku 5.5 call that read 150,000 prompt tokens in a main-thread interaction
      When the session is refolded with the current catalogue
      Then the session's cost is the long-context cost of 0.0185 USD

    @unit
    Scenario: The upgrade's refold stores a long Haiku call's session at its long-context cost
      Given a worker installing the coding agent module over memory stores
      And its event log holds a Claude Code Haiku 5.5 call that read 150,000 prompt tokens in a main-thread interaction
      When the upgrade runs the session repricing step through the replay engine
      Then the stored session's cost is the long-context cost of 0.0185 USD
      And running the step again leaves that cost

    @unit
    Scenario: The upgrade's refold stores a long call's per-call row at its long-context cost
      Given a worker installing the coding agent module over memory stores
      And its event log holds a pi Haiku 5.5 call that read 150,000 prompt tokens with five-minute cache writes
      When the upgrade runs the call repricing step through the replay engine
      Then the call's one stored row costs the long-context 0.0155 USD
      And running the step again leaves that one row

    @unit
    Scenario: Running the refold twice leaves the same cost
      Given a session the refold has already corrected
      When the refold runs again
      Then the session's cost is unchanged
      And the second run replays only what arrived after the first run's cursor

    @unit
    Scenario: A dry run of the refold saves nothing
      Given the repricing step
      When it runs as a dry run
      Then it saves no checkpoint

  Rule: A replay corrects rows and has no other effect

    @unit
    Scenario: A replay write sends no session-stored fact and stamps nothing
      Given the session store carries the sessions-stored hook
      When a replay writes a session
      Then the row is stored
      And the hook is not called
      And a live write still calls it

    @unit
    Scenario: A live event after a replay folds onto the corrected cost, not a stale cached one
      Given a session whose flat-rate cost is held in the fold cache
      When a replay writes its corrected cost
      And a live event for the session is folded inside the cache's lifetime
      Then the live event folds onto the corrected cost
      # The replay caches the corrected row; a cache write that fails fails the replay write.

    @unit
    Scenario: A call redelivered after the refold is not counted twice
      Given a replay refolded a session from its calls
      When the queue redelivers one of those calls
      Then the stored session already records the call as applied
      And the redelivered call is not folded again
