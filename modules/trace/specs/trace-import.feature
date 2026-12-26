Feature: Old traces of a self-hosted install come in through an import door
  Version 3 stores traces in ClickHouse, and a self-hosted install that kept them in Elasticsearch
  can bring them along with `cmd/esimport`. The door takes whole traces with their own ids and
  times, up to five years old. It is closed by default and always on LangWatch Cloud.
  Decisions: dev/docs/adr/289-old-traces-come-in-through-an-import-door.md

  # The setting

  @unit
  Scenario: The import door is closed by default
    Given an install that has not set LANGWATCH_TRACE_IMPORT_ENABLED
    When an importer reads the import settings or sends traces
    Then both are refused with trace_import_disabled
    And nothing is stored

  @unit
  Scenario: The import setting is read from the environment
    Given an install with no import setting, or with LANGWATCH_TRACE_IMPORT_ENABLED set to true
    When the trace module reads its configuration
    Then the import is off in the first and on in the second

  @unit
  Scenario: The import door stays closed on LangWatch Cloud
    Given a Cloud deployment with LANGWATCH_TRACE_IMPORT_ENABLED set to true
    When an importer sends traces
    Then it is refused with trace_import_disabled

  @unit
  Scenario: An importer reads what an import must fit
    Given an install with the import switched on
    When an importer reads the import settings
    Then it learns how far back the import reaches, the project's trace retention and the request size

  # What is kept

  @unit
  Scenario: An imported trace keeps its ids, times, metadata and labels
    Given a trace that started two years ago with a thread, a user, a customer, labels and custom metadata
    When it is imported
    Then its spans are recorded with their own ids and times
    And the thread, user, customer, labels and custom metadata are on them

  @unit
  Scenario: An imported evaluation keeps its own type, inputs and time
    Given an old trace with an evaluation that finished a minute after the trace
    When it is imported
    Then the evaluation is recorded with its own id, evaluator type, inputs and finish time

  @unit
  Scenario: An imported user event keeps its own time
    Given an old trace with a thumbs down and its feedback text
    When it is imported
    Then the event is recorded on the trace with its own id, time, vote and feedback

  # What is refused

  @unit
  Scenario: One unreadable trace does not refuse the others
    Given a request with a good trace, one without spans and one with a time in seconds as text
    When it is imported
    Then the good trace is imported
    And the others are rejected, each with its reason

  @unit
  Scenario: A trace the project would delete at once is rejected
    Given a project that keeps traces for 49 days
    When a trace that started 60 days ago is imported
    Then it is rejected, naming the 49 days
    And a trace older than five years is rejected on every project

  @unit
  Scenario: A trace the pipeline did not take is reported as failed
    Given a span the pipeline fails to take
    When its trace is imported
    Then that trace is reported as failed, to be sent again
    And its evaluations are not recorded

  @unit
  Scenario: A trace the project does not take is rejected
    Given a trace that was erased on request
    When it is imported
    Then it is rejected, and its evaluations are not recorded

  @unit
  Scenario: A trace with an evaluation that cannot be stored is rejected whole
    Given a trace with an evaluation that finished before 1970, or names an empty evaluator
    When it is imported
    Then it is rejected with the reason
    And none of its spans is recorded

  @unit
  Scenario: A trace with very many parts does not flood the queue
    Given a trace with 120 evaluations and one with more than 10,000 spans, evaluations and events
    When they are imported
    Then the evaluations of the first are recorded in groups of 50
    And the second is rejected, naming the limit

  # The plan's month

  @unit
  Scenario: Imported traces of earlier months do not count towards the plan
    Given a plan whose month is full
    When traces that started before the current month are imported
    Then they are imported, and the plan is not asked
    And the number of uncounted traces is logged with the project

  @unit
  Scenario: Imported traces of the current month count like any other
    Given a plan whose month is full
    When a trace that started in the current month is imported beside an older one
    Then the current one is refused as over the limit
    And the older one is imported

  @unit
  Scenario: A trace that runs into the current month asks the plan
    Given a plan whose month is full
    When a trace that started last month and has a span or a user event of this month is imported
    Then it is refused as over the limit

  @unit
  Scenario: A failure to ask the plan is not a full month
    Given the plan cannot be read
    When a trace of the current month is imported
    Then the request fails, to be sent again
    And nothing is stored

  @unit
  Scenario: An uncounted span never hides a counted one of the same trace
    Given an imported trace with a span of last month and one of this month
    When both settle into the month's trace count
    Then each settles in a job of its own, and the trace is counted

  @unit
  Scenario: The meter leaves out imported spans of earlier months only
    Given spans received this month that started last month and this month
    When entitlement meters them
    Then an imported span of last month writes no billable event and no trace
    And an imported span of this month and any span of a normal door are counted

  # Sent twice

  @unit
  Scenario: A span imported twice is recorded once
    Given an imported span that an earlier request recorded
    When it is imported again, in a later request or twice in one batch
    Then no second event is recorded, so its tokens and cost are not added again
    And a retry of the request that recorded it still reaches the projections
    And a span of a normal door is recorded as before

  # The mark

  @unit
  Scenario: Only the import door can mark a span as imported
    Given a sender that writes the imported mark on a span, its resource, or nested in a map
    When the span is recorded through a normal door
    Then the mark is gone
    And a span of the import door carries it, also when its content was spooled or a rule drops
      every langwatch attribute

  # A project's first trace is still noted when it is an imported one: its pages open with it.
  @unit
  Scenario: Nothing reacts to an imported trace as news
    Given an imported span of a trace that started a minute ago and failed
    When its events reach evaluation, automation and the failed-trace fact
    Then no online evaluation, alert, automation or failed-trace fact follows
