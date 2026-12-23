Feature: Trace span-tree read service

  @unit
  Scenario: A span tree is read page by page with the live response shape
    Given a trace exists with projected span summaries
    When the Trace service reads a page for the trace's project
    Then every tracesV2 SpanTreeNode field is preserved
    And the next cursor contains the last returned span's timestamp and id

  @unit
  Scenario: A tree cost is withheld for a restricted viewer
    Given a span has a cost
    When the viewer cannot see costs
    Then the span's cost is null
    And all other span-tree fields are unchanged

  @unit
  Scenario: A trace read is tenant scoped
    Given a trace belongs to project "project-1"
    When the Trace service reads it for project "project-2"
    Then it returns an empty page with a null cursor

  @unit
  Scenario: A stale occurrence timestamp still reads the trace
    Given the bounded occurrence-time lookup returns no rows
    When the Trace service reads the span tree
    Then the persistence adapter retries without the occurrence-time bound

  @unit
  Scenario: A live waterfall receives row-version updates
    Given a span closes after its initial projection
    When the Trace service reads updates after the prior row version
    Then it returns the updated span in start-time order
    And the query is not bounded by occurrence time

  @unit
  Scenario: Full-read characterization preserves storage and projected summary distinctions
    Given a trace has a frozen storage anchor, an earlier span start, topic identities, and reserved token metrics
    When the legacy viewer or export read maps its trace summary
    Then its reported start is the earliest span start rather than the storage anchor
    And topic and subtopic identities remain in metadata
    And every reserved token metric remains in the response
    And trace_summaries, trace_analytics, and timeseries rollups are not substituted for one another

  @unit
  Scenario: Cost fallback remains owned by one canonical implementation
    Given a span has no persisted positive cost but has custom, cache, audio, model, or guardrail pricing inputs
    When the Trace service reads the span for a viewer who can see costs
    Then a persisted positive cost wins unchanged
    And otherwise it delegates to the canonical ModelProviderService estimateCost
    And the span-tree response shape remains unchanged

  @unit
  Scenario: Loaded-trace find remains a browser-owned presentation behaviour
    Given the app supplies the currently loaded trace rows to the Trace browser package
    When the viewer searches, cycles, or closes the find bar
    Then matching rows are indexed and highlighted without another trace request
    And the app retains only query, shortcut, and visual-skin composition

  # The LLM-mode read hands a trace to a model rather than to a screen, so its
  # three timestamps are rendered as a reader would say them. Recent times read
  # as an interval; anything older than a day reads as a date, because
  # "97 hours ago" tells a model nothing it can act on.

  @unit
  Scenario: A time inside the last day reads as an interval
    Given a trace whose start is minutes old
    When it is read in LLM mode
    Then the start reads as an interval ending in "ago"

  @unit
  Scenario: A time older than a day reads as a date
    Given a trace whose start is more than a day old
    When it is read in LLM mode
    Then the start reads as a day, month and time of day rather than as an interval

  @unit
  Scenario: A missing timestamp reads as nothing rather than as 1970
    Given a trace carrying no insert or update time
    When it is read in LLM mode
    Then those times read as empty strings, not as dates at the epoch

  @unit
  Scenario: An ai.generateText span's input reads as chat messages
    Given a Vercel AI SDK span whose input messages are stored as a messages envelope
    When the span is read for the trace drawer
    Then its input is a chat_messages list holding those messages, as the trace schema declares

  @unit
  Scenario: A single stored message reads as a one-message chat
    Given a span whose output messages are stored as one message record
    When the span is read
    Then its output is a chat_messages list holding that one message

  @unit
  Scenario: A chat value that carries no messages reads as json
    Given a span whose input messages attribute holds a record without messages
    When the span is read
    Then its input is read as json rather than an invalid chat_messages value

  @unit
  Scenario: A span whose own attributes share a name with a request param still reads
    Given a span whose own attributes include "user.*" and "stop.*" keys
    When the trace is read with its spans
    Then the span's params carry those attributes as objects
    And the spans match the declared output

  @unit
  Scenario: AI SDK tool parts in a stored message satisfy the trace schema
    Given a stored assistant message holding a "tool-call" part and a tool message holding a "tool-result" part
    When the trace is read with its spans
    Then the chat message schema accepts both parts as stored

  @unit
  Scenario: A trace read for a private organization whose route is missing answers the handled refusal
    Given an organization recorded as private whose ClickHouse route is missing
    When one of its traces is read with its spans
    Then the read is refused with private_dataplane_unavailable (503)
    And it is not wrapped into a bare internal_error

  @unit
  Scenario: A thread trace id read runs one keys-only statement
    Given a caller asks for the trace ids of two threads
    When the read runs
    Then one trace_summaries statement runs, fenced to the caller's project
    And it reads no captured content

  @integration
  Scenario: A thread trace id read answers each thread's ids, oldest first
    Given two threads holding traces at different times, one trace stored in two versions
    When a caller reads both threads' trace ids
    Then each thread answers its own trace ids once each, oldest first

  @integration
  Scenario: A thread longer than the trace ceiling is read from its newest traces
    Given a thread holding more traces than the read's trace ceiling
    When a caller reads the thread's traces with their spans
    Then the newest traces up to the ceiling come back with their spans
    And the oldest traces past the ceiling are left out

  @integration
  Scenario: A thread trace id read over the ceiling keeps the newest ids
    Given a thread holding more traces than the read's trace ceiling
    When a caller reads the thread's trace ids
    Then the newest trace ids up to the ceiling come back, oldest first

  @integration
  Scenario: A thread read under a byte budget weighs stored span sizes before reading spans
    Given a thread whose stored spans weigh more than the caller's byte budget
    When a caller reads the thread's traces with a byte budget per thread
    Then only the newest traces whose stored spans fit the budget are read with their spans
    And the newest trace is read even when it alone weighs more than the budget
