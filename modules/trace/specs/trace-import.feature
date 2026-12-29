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

  # Many at a time

  @unit
  Scenario: Old traces are handed on together, recent ones span by span
    Given a trace of an earlier month and one of the current month, each with an evaluation
    When they are imported in one request
    Then the old one is handed on whole, with what its evaluation leaves on it
    And the recent one is recorded span by span, and its evaluation on its own

  @unit
  Scenario: A trace of the last two days is recorded span by span
    Given a trace whose last span started less than two days ago
    When the import door asks whether it may be written with many others
    Then it may not, also when it started in an earlier month

  @unit
  Scenario: The first trace of an empty project goes the normal way
    Given a project without traces
    When two old traces are imported
    Then one is recorded span by span, so the project's pages open
    And the other is handed on with the old ones

  @unit
  Scenario: Evaluations that could not be sent together fail their traces
    Given old traces with evaluations and a queue that refuses them
    When they are imported
    Then each of those traces is reported as failed, to be sent again
    And an old trace without evaluations is imported

  @unit
  Scenario: Old traces travel in commands the queue can carry
    Given 450 old traces, or old traces with very long spans
    When they are handed to the pipeline
    Then no command holds more than 200 traces or about 8 million characters
    And no trace is split between two commands

  @unit
  Scenario: Old traces of many weeks travel in several commands
    Given 120 old traces, each a week older than the next
    When they are handed to the pipeline
    Then no command holds traces of more than 50 different weeks

  @unit
  Scenario: A trace no command can carry goes span by span
    Given a trace of more than 16 million characters, or one whose spans cover more than 50 weeks
    When it is handed to the pipeline beside a small one
    Then its spans and its outcomes are recorded on their own
    And the small one travels whole

  @unit
  Scenario: A refused trace that goes span by span fails alone
    Given a trace no command can carry, beside one that was queued whole
    When the queue refuses its spans, or its outcomes
    Then every span of that trace is answered as failed, to be sent again
    And the other trace is answered as queued

  @unit
  Scenario: A trace with a failed span is sent as a whole later
    Given an old trace with a span that could not be prepared
    When it is handed to the pipeline beside a trace without one
    Then none of its spans is queued and each is answered as failed, to be sent again
    And the other trace travels whole

  @unit
  Scenario: A trace with a dropped span keeps its other spans
    Given an old trace with a span that a rule of the project leaves out
    When it is handed to the pipeline
    Then its other spans travel in one command

  # Redis
  # An import holds millions of spans, so it keeps little in Redis: one key a trace for half an
  # hour, and no copies of what it stored.

  @unit
  Scenario: A trace sent again while it is queued is not queued twice
    Given an old trace that an earlier request queued
    When it is sent again within half an hour
    Then it is answered as imported, and neither its spans nor its evaluations are queued again
    And a trace that holds more than it did before, or other spans but as many, is queued

  @unit
  Scenario: A request whose hold ran out does not free a trace another request took
    Given an old trace whose hold ran out while its request was slow
    And another request that took the trace since then
    When the slow request fails and frees its traces
    Then the trace is still held for the other request

  @unit
  Scenario: A trace another request is sending waits for its answer
    Given an old trace that another request is still sending
    When it is sent again
    Then it is answered as failed, to be sent again, and is not queued

  @unit
  Scenario: A trace that was not queued can be sent again at once
    Given an old trace whose spans could not be queued
    When it is sent again
    Then its spans are queued

  @unit
  Scenario: Evaluations that were not queued are sent again without their spans
    Given an old trace whose spans were queued and whose evaluations were not
    When it is sent again
    Then its evaluations are queued and its spans are not

  @unit
  Scenario: An import works when Redis does not answer
    Given a Redis that fails every call
    When an old trace is sent
    Then it is queued, and the worker finds a repeat by itself

  @unit
  Scenario: An import waits while Redis is nearly full
    Given a Redis that uses more than 80 percent of its memory limit
    When traces are sent
    Then the request is refused with the time to wait, and nothing is queued
    And the import command sends them again after that time

  @unit
  Scenario: An import leaves no copies of what it stored in the cache
    Given a fold cache that holds an older state of a trace
    When an import writes the trace
    Then the older state is gone and no new one is kept

  @unit
  Scenario: A command that could not be sent fails its spans
    Given a queue that refuses the command of many old traces
    When they are handed to the pipeline
    Then every one of their spans is answered as failed, to be sent again

  @integration
  Scenario: Traces imported together leave the rows a span by span import leaves
    Given old traces with spans, tokens, errors, evaluations and events
    When they are imported many at a time
    Then every table holds what recording them span by span leaves there
    And no online evaluation, automation or alert runs on them

  @integration
  Scenario: An import retried between two tables counts nothing twice
    Given an import whose insert into one table is refused after others were written
    When its job runs again
    Then every table holds what an import that was never refused leaves there

  @integration
  Scenario: A trace stored already is not added again
    Given traces that were imported before, or that arrived through a normal door
    When they are imported again
    Then every table is as it was
    And only the event log notes the verdict of an evaluation that came in live a second time

  @integration
  Scenario: A new evaluation of a stored trace leaves its outcome on it
    Given a trace that was imported without its evaluation
    When the same trace is imported with the evaluation, and its job is delivered twice
    Then every table holds what importing the whole trace once leaves there

  @integration
  Scenario: A span that arrives after its trace was imported joins it
    Given a trace that was imported with only one of its spans
    When the whole trace is sent, imported again or through a normal door
    Then every table holds what the whole trace leaves there

  # The command

  @unit
  Scenario: A check of an unfinished import is no go-ahead
    Given an import that stopped before every trace was sent
    When the command checks it
    Then it looks for the traces that were sent
    And it fails and says that the import is not finished, also in its JSON summary

  @unit
  Scenario: Equal evaluations of different traces stay apart
    Given two traces with the same evaluation, which version 2 named after its content alone
    When the command converts them
    Then each evaluation has an id of its own, the same on every run

  @unit
  Scenario: The text of a trace without spans stays as it was
    Given a trace that kept only its own input and output, which are "null" and a text in quotes
    When the command converts it
    Then its one span holds those texts unchanged

  @unit
  Scenario: A checkpoint belongs to one pair of addresses
    Given the checkpoint of a finished import
    When the command runs with it against another LangWatch or another Elasticsearch
    Then it refuses to start, and names the flag for another file
    And an address with an encoded slash in its path is another address
    And no user or password is in the file

  @unit
  Scenario: The command follows no redirect
    Given an Elasticsearch or a LangWatch that redirects to another address
    When the command asks it
    Then the key is not sent to that address
    And the command stops and names it

  @unit
  Scenario: Each page of a check gets the time to settle
    Given a check that has run for longer than its -settle time without waiting for a trace
    When a trace of the next page shows up only after a few questions
    Then that trace is not reported as missing

  @unit
  Scenario: Slow answers count towards the time to settle
    Given a trace that is missing, and a LangWatch that takes long to answer
    When the command has looked for it for the -settle time, answers included
    Then it reports the trace as missing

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
    Given spans received this month that started last month, also less than a millisecond before its
      end, and this month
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

  @unit
  Scenario: An evaluation of a recent trace imported twice is reported once
    Given a trace of the current month whose first evaluation an earlier request recorded
    When the trace is imported again with that evaluation and a new one
    Then only the new evaluation is recorded, so the hourly counts hold each once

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

  @integration
  Scenario: A retry counts the new span of a known trace once
    Given a stored trace that got a new span, and three new traces, in one import
    And one table refuses the first insert
    When its job runs again
    Then every table holds what an import that was never refused leaves there

  @integration
  Scenario: An import delivered again counts a live span in between once
    Given an import that was stored, and a live span that then joined one of its traces
    When the import's job is delivered again
    Then every table counts the imported spans and the live one once

  @integration
  Scenario: An import delivered again after its last write replaces its rows
    Given an import whose job failed after its last insert
    When its job runs again
    Then every table except the hourly rollup holds each trace once

  @integration
  Scenario: An import into a trace that is live joins the state in the cache
    Given a live trace whose state is in the fold cache
    When an import brings in more of that trace, and its job is delivered twice
    Then every table counts the live parts and the imported ones once

  @unit @integration
  Scenario: Old traces sent twice at once count once
    Given the same old traces sent again before the first job ran
    When both jobs run
    Then they run one after the other, and the second one adds nothing

  @integration
  Scenario: An import into a stored trace leaves its rows where they are filed
    Given a trace that is stored, live or by an import, and that no worker holds in its cache
    When an import brings in a span of it from 4 or 12 days before, or 12 days after
    Then the trace's rows count both spans
    And they stay in the week they were filed under

  @integration
  Scenario: Old traces of many weeks are all stored
    Given 200 old traces, each a week older than the next
    When they are imported in one request
    Then every table holds all of them
