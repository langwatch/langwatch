Feature: A spent job of an order-free trace subscriber is dead-lettered, not left blocking its trace
  As the operator of the worker's event-sourcing queue
  I want each subscriber on a trace's events whose order is not load-bearing to dead-letter a job
  that fails non-retryably or runs out of retries
  So that one bad job never stops every later job of that trace's lane, and I can still redrive it
  from the dead-letter queue once its cause is fixed.

  Each lane below is grouped per trace and its handler either reads the trace's current state when
  it runs or acts once per trace, so it is order-free (dev/docs/ARCHITECTURE.md section 9):
  trace's deferredOriginResolution and traceFailed, automations.traceSpanTriggerMatch,
  evaluation_processing.traceEvaluationTrigger, simulation_processing.traceSpanMetricsSync,
  experiment_run_processing.traceSpanMetricsSync and
  coding_agent_processing.codingAgentSpanFactsDispatch. Each lane opts in on its own options, never
  through a shared helper, and every lane that has not opted in keeps blocking its group. A job
  queued before this declaration still blocks: the outcome is decided when a job is sent. The
  framework side is packages/eventing/specs/subscriber-dead-letter.feature.

  @unit
  Scenario: Each order-free trace subscriber declares that a spent job is dead-lettered
    Given a subscriber on a trace's events, grouped per trace, whose handler is order-free
    When its pipeline registers it
    Then it declares that a spent job is dead-lettered

  @unit
  Scenario: Opting one lane in leaves the lanes built from the same settle helper as they were
    Given a lane built from the same settle helper as an order-free trace subscriber
    And that lane declares nothing about a spent job of its own
    When its pipeline registers it
    Then a spent job of that lane still blocks its group, until the lane itself opts in
