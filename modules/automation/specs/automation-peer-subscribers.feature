Feature: Automation reacts to trace's and evaluation's existing events from its own side
  Trace and evaluation know nothing of automation. Automation's peer subscribers listen to their
  existing events, carry main's settle windows, and read the folded state through TraceApi and
  EvaluationApi. Delivery is at least once, so each reaction hands the same inputs on
  redelivery and the match identity dedupes it (ARCHITECTURE §9).

  @unit
  Scenario: Automation carries main's settle windows on its own peer lanes
    When automation's pipeline registers its peer subscribers
    Then trace trigger matching settles 30 seconds per trace
    And evaluation trigger matching waits 10 seconds per settled result with a 30 second dedup
    And graph sweeps debounce 5 seconds per tenant in one lane per tenant

  @unit
  Scenario: A trace's span event wakes trace trigger matching, the same on redelivery
    Given trace recorded a span for a trace that passes the origin guard
    When automation's peer subscriber receives it twice
    Then trace trigger matching records the same match identity both times

  @unit
  Scenario: Automation applies trace's origin guard to the folded summary
    Given a trace with no resolved origin, a stale event, or no summary yet
    When automation's trace trigger matching runs
    Then it records no match

  @unit
  Scenario: An evaluation's settling event wakes evaluation trigger matching, the same on redelivery
    Given evaluation reported a settled run on a trace
    When automation's peer subscriber receives it twice
    Then evaluation trigger matching runs with the same status and trace both times

  @unit
  Scenario: A completed evaluation's trace is read through EvaluationApi
    Given a completed evaluation event, which carries no trace id
    When automation matches it
    Then the run's trace is read through EvaluationApi and the evaluation triggers are matched

  @unit
  Scenario: An evaluation in a project with no evaluation trigger reads no trace
    Given a project whose active automations read no evaluation
    When one of its evaluations settles on a trace
    Then automation returns without reading the trace summary
    And it records no match

  @unit
  Scenario: An evaluation settled late still matches, judged stale by its processing time
    Given a monitor evaluation dated by its trace's span end, which ended over an hour ago
    When its settling event, created now, reaches evaluation trigger matching
    Then the evaluation triggers are matched
    And an event created over an hour ago is still skipped as stale

  @unit
  Scenario: A late application mark wakes trace trigger matching before the summary folds it
    Given a trace with no origin that started over an hour ago
    And the deferred fallback has just written its origin resolution, dated at the trace's start
    And the trace's summary has not folded that origin yet
    When the origin resolution reaches trace trigger matching
    Then the trace triggers are matched on the origin the event names
    And the same event created over an hour ago is still skipped as stale

  @unit
  Scenario: A late application mark is matched once the summary has had its settle window
    Given a trigger with a condition on origin
    And a trace whose origin is written five minutes after the trace started, dated at its start
    When the trace's summary stores that origin a few seconds after it is written
    Then the trigger alerts on the trace

  @unit
  Scenario: A result on a trace too old for online evaluations fires no alert
    Given a trace that started more than four days ago: the three days online evaluations wait for a late trace, and a day for its evaluation to run
    When a re-run or an SDK report settles an evaluation on it now
    Then the evaluation triggers are not matched
    And a result on a trace that started three days ago still matches

  @unit
  Scenario: Project activity wakes the graph-alert sweep, the same on redelivery
    Given trace or evaluation recorded activity for a project
    When automation's peer subscriber receives it twice
    Then the project's graph triggers are swept with the same inputs both times

  @unit
  Scenario: A batch result checks graph alerts at once, whatever period it is dated in
    Given an evaluation result dated at the end of a period that ended sixteen hours ago
    When the result is written now
    Then the project's graph alerts are checked at once

  @unit
  Scenario: A burst of span events for one trace stages one match per trigger
    Given trace recorded many spans for one trace inside its settle window
    When automation's trace trigger matching settles them
    Then one trigger match is staged per trigger, not one per span

  @unit
  Scenario: Settled evaluations of one trace stage one match per trigger
    Given several evaluations of one trace settle inside the settle window
    When automation's evaluation trigger matching settles them
    Then every result is read, one at a time per trace
    And one trigger match is staged per trigger, not one per evaluation

  @unit
  Scenario: A later result on the same trace opens a settle window of its own
    Given two evaluations of one trace whose results land a minute apart
    When automation's evaluation trigger matching records both
    Then the later result's match is not dropped as a repeat of the earlier one
    And a redelivered result keeps the same match identity

  @unit
  Scenario: A failing result at the end of a settle window still sends its alert
    Given a passing result of a trace opens a settle window
    And a failing result of the same trace lands just before the window closes
    When the match settles
    Then the failing result is already stored, so the alert reads it

  @unit
  Scenario: A non-terminal evaluation event never hides a settled one
    Given a settled evaluation of a trace is waiting in the evaluation lane
    When a non-terminal evaluation event for the same trace arrives
    Then the settled evaluation still matches its triggers

  @unit
  Scenario: A stale evaluation event never hides a fresh settled one
    Given a fresh settled evaluation of a trace is waiting in the evaluation lane
    When a settled evaluation event older than an hour for the same trace is redelivered
    Then the stale event waits on its own
    And the fresh evaluation still matches its triggers

  @unit
  Scenario: The trigger match queue drops only what the match identity drops
    Given two trigger matches for one trigger and trace
    When both are staged
    Then the queue keeps one exactly when the event log would keep one
