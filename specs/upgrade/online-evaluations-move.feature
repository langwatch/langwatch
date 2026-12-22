Feature: Online evaluations move to engines and queries on upgrade
  A self-hosted install upgrading from the previous release holds evaluators with no stored
  engine and online evaluations with preconditions and no query. The worker's two tenant steps
  (evaluator:move-to-engines, monitor:move-to-queries) leave every langevals evaluator moved or
  left with a reason, and every online evaluation's query mapped or left with a reason. ADR-271.

  Background:
    Given a self-hosted install whose project holds one online evaluation per langevals evaluator type
    And online evaluations with conditions, at conversation level and as a guardrail

  @integration
  Scenario: Every langevals online evaluation is moved or left with a reason on upgrade
    When the worker runs both tenant steps for the organization
    Then no project is held, and the organization finishes unless an evaluator's move waits for a person
    And every evaluator is moved, already moved or left with a known reason
    And every online evaluation stays enabled
    And every trace-level one, and the conversation-level one with a supported idle timeout, gets a query and keeps its conditions
    And the guardrail and the conversation-level one with no idle timeout are left with a known reason

  @integration
  Scenario: A second pass of both online evaluation move steps changes nothing
    Given the worker ran both tenant steps for the organization
    When the worker runs both tenant steps again
    Then no evaluator is moved again and no query is written again
    And every online evaluation and evaluator version is as the first pass left it
