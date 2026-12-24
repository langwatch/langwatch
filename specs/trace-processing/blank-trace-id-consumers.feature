Feature: A trace event whose trace id addresses no trace is skipped, never retried

  Ingestion still stores a span whose trace id is empty, or holds only NUL bytes or
  whitespace; refusing it at the door is separate work. Every queue consumer of such an
  event used to hand the id to a trace read or a command that refuses it, so the job
  failed on every attempt and its group on the event-sourcing jobs queue stopped for good.

  Trace owns one rule, `addressesATrace`, which every blank-id check in the trace module
  shares. Each consumer checks it before it reads the trace or names it in a command,
  logs one warning that names the consumer, and completes, so its group keeps moving.
  An id with a NUL byte among other characters is a real id and is processed as before.

  @unit
  Scenario: Trace's rule says which ids address a trace
    Given the trace ids "", "\u0000", "\u0000\u0000\u0000\u0000", " ", "\t\n" and " \u0000 "
    Then none of them addresses a trace
    And "ab\u0000cd" and a 32-character hex id do

  @unit
  Scenario: Every blank-id check in trace gives the rule's answer
    Given a trace id that holds only NUL bytes
    Then an evaluation naming it does not wait for its trace
    And the explorer selection does not take it

  @unit
  Scenario: The deferred origin check skips a trace whose id addresses no trace
    Given a deferred origin check armed by a span whose trace id is empty
    When the check runs
    Then it reads no summary and sends no resolveOrigin
    And it logs one warning naming deferredOriginResolution

  @unit
  Scenario: A failed span on a trace whose id addresses no trace records no trace_failed
    Given a failed span whose trace id is empty
    When trace's failed-trace subscriber handles it
    Then it records no trace_failed and completes
    And it logs one warning naming trace_processing.traceFailed

  @unit
  Scenario: Automation's trace trigger matching skips a trace whose id addresses no trace
    Given a span event or an origin resolution whose trace id is empty
    When automation's trace trigger matching handles it
    Then it reads no summary, records no match and completes
    And it logs one warning naming its lane, traceSpanTriggerMatch or traceOriginTriggerMatch

  @unit
  Scenario: Evaluation's trace trigger skips a trace whose id addresses no trace
    Given a span event or an origin resolution whose trace id is empty
    When evaluation's trace trigger handles it
    Then it reads no summary, queues no evaluation and completes without a retry
    And it logs one warning naming its lane, traceEvaluationTrigger or traceOriginEvaluationTrigger

  @unit
  Scenario: Scenario's span metrics sync skips a trace whose id addresses no trace
    Given a span event whose trace id is empty
    When scenario's span metrics sync handles it
    Then it reads no summary, sends no computeRunMetrics and completes
    And it logs one warning naming simulation_processing.traceSpanMetricsSync

  @unit
  Scenario: Experiment's span metrics sync skips a trace whose id addresses no trace
    Given an experiment span event whose trace id is empty
    When experiment's span metrics sync handles it
    Then it reads no summary, sends no computeExperimentRunMetrics and completes
    And it logs one warning naming experiment_run_processing.traceSpanMetricsSync

  @unit
  Scenario: Coding-agent span facts skip a span whose trace id addresses no trace
    Given a coding-agent span whose trace id is empty
    When coding-agent's span facts dispatch handles it
    Then it contributes no span facts and completes
    And it logs one warning naming coding_agent_processing.codingAgentSpanFactsDispatch
