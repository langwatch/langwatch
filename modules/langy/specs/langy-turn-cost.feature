Feature: What a Langy turn costs
  Every model call a Langy turn makes goes through the AI gateway, which prices it once on the
  control plane. The Langy relay names the turn on each call, the gateway echoes that name onto
  the call's spend record, and Langy adds each priced call to the turn it names. A module reads
  the turn's total with `LangyApi.findTurnCost` (ADR-232 decision 20).

  Background:
    Given a Langy conversation "conversation-1" in project "project-1" with a turn "turn-1"

  Rule: the relay, never the worker, names the turn

    @unit
    Scenario: The relay names the turn on every model call
      Given the turn "turn-1" has started on the worker
      When the worker makes a model call
      Then the call reaches the gateway with metadata naming "conversation-1" and "turn-1"

    @unit
    Scenario: Metadata the worker sent is kept, but never its turn
      Given the turn "turn-1" has started on the worker
      When the worker makes a model call with metadata of its own
      Then the gateway sees the worker's own keys beside the relay's turn
      And a turn or conversation the worker named is replaced by the relay's
      And metadata the gateway would drop leaves only the relay's turn
      And before any turn starts the call names no turn

  Rule: each priced call is added to its turn once

    @unit
    Scenario: A priced call of the turn records its cost on the turn
      Given the gateway confirmed a call priced at 1500000 nano-USD naming "turn-1"
      When Langy reads the confirmed spend
      Then a turn_cost_recorded event names "conversation-1", "turn-1" and the call's request
      And it carries 1500000 nano-USD and 0.0015 USD

    @unit
    Scenario: A spend that names no Langy turn records nothing
      Given the gateway confirmed a call whose metadata names no Langy turn
      When Langy reads the confirmed spend
      Then no turn_cost_recorded event is sent
      And a call naming a turn this project does not hold records nothing either

    @unit
    Scenario: A turn's calls add up, and a redelivered call counts once
      Given turn_cost_recorded events for two calls of "turn-1" at 1000000 and 2500000 nano-USD
      And the first call's event is delivered again
      When the turn is folded
      Then the turn's cost is 3500000 nano-USD over 2 calls

  Rule: a module reads the turn's total

    @unit
    Scenario: A module reads what a turn cost so far
      Given "turn-1" has two priced calls totalling 3500000 nano-USD
      When a module asks findTurnCost for "turn-1"
      Then it reads one entry of 0.0035 USD over 2 calls
      And a turn with no priced call reads no entry
