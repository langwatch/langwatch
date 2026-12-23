Feature: A new online evaluation judges the live application's traffic
  A new online evaluation starts with one condition that keeps the traffic of the live application
  and leaves out simulations, experiments, playground runs and other tests. It is an ordinary
  condition: Plain words shows it, the Query tab holds it as LangWatchQL, and removing it judges
  everything. A trace whose origin is not known yet counts as application, as it does in every
  other origin filter. The condition comes from one function of the evaluator contract, which the
  templates use too.

  Rule: The condition is the same everywhere it is written

    @unit
    Scenario: The default scope keeps traces with no origin yet
      Given the shared condition for a trace and for a conversation
      When each is written
      Then it keeps the origins '' and application
      And a trace reads its origin attribute and a conversation reads Origin

    @unit
    Scenario: The default scope of a trace is checked as the trace arrives
      Given a statement over traces with the default scope
      When its match plan is made
      Then the condition is checked on the arriving trace as an origin filter
      And the evaluation stays off the micro-batch

  Rule: Plain words shows it and lets people remove it

    @integration
    Scenario: A new evaluation says it reads the live application
      Given a new online evaluation
      When the editor opens
      Then Plain words reads "Every trace from your live application, not tests or simulations"
      And the Query tab holds the condition on the origin attribute

    @integration
    Scenario: Removing the condition judges every trace
      Given a new online evaluation
      When the live application condition is removed
      Then the statement has no condition on the origin

    @unit
    Scenario: The condition follows the item it filters
      Given a new online evaluation with the live application condition
      When its level changes between trace and conversation
      Then the condition is rewritten for the new item
      And an evaluation without the condition does not gain it

    @unit
    Scenario: A condition someone wrote on other origins stays as they wrote it
      Given a statement that keeps only one origin, or another list of origins
      When it is read
      Then it is not shown as the live application condition

    @integration
    Scenario: An existing evaluation keeps the statement it was saved with
      Given a saved online evaluation without a condition on the origin
      When the editor opens it
      Then no live application condition is shown or added

  Rule: The estimate and Test it read the same traffic

    @integration
    Scenario: The cost estimate and Test it use the default scope
      Given a new online evaluation
      When the editor asks for its cost and Test it runs
      Then both send the statement with the live application condition

  Rule: Only application traffic is judged at each level

    @unit
    Scenario: Ten of twenty traces are judged at trace level
      Given ten application traces, some with no origin yet, and ten simulation traces
      When a trace-level evaluation with the default scope matches them
      Then only the ten application traces are judged

    @integration
    Scenario: Ten of twenty traces are judged at batch level
      Given ten application traces, some with no origin yet, and ten simulation traces
      When a batch evaluation with the default scope runs
      Then only the ten application traces are in the batch

    @integration
    Scenario: Ten of twenty conversations are judged at conversation level
      Given ten application conversations, some with no origin yet, and ten simulation conversations
      When a conversation-level evaluation with the default scope matches them
      Then only the ten application conversations are judged
