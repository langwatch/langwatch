# Decision record: dev/docs/adr/251-a-trace-id-that-addresses-no-trace-is-refused-where-it-enters.md
Feature: A span is only accepted under a trace id that can name a trace

  A span arrives with the id of the trace it belongs to. Some senders send an id
  that names nothing: empty, only spaces, holding a NUL byte, or, over
  OpenTelemetry, the all-zero id the protocol calls invalid. Stored, such a span
  fails every step that later looks its trace up, and a NUL byte breaks every
  database write that keeps the id as text.

  So every place a span enters with an id LangWatch did not make refuses such an
  id and says why. Over OpenTelemetry only the span is refused and the rest of
  its batch is kept; the REST endpoints refuse the request, as they already do
  for a missing trace id. Any other id, hex or not, of any length, is accepted
  as before.

  Background:
    Given a project sending spans to LangWatch

  Rule: Over OpenTelemetry, only the span is refused

    @integration
    Scenario: An OTLP/JSON span whose trace id is empty, blank or holds a NUL byte is refused while its neighbours are recorded
      Given an OTLP/JSON batch holding a span with a good trace id and spans whose trace ids are empty, only spaces, only NUL bytes, or hold a NUL byte
      When the batch is exported
      Then the answer is 200 and reports every bad span as rejected
      And the error message names each reason once, with how many spans it refused
      And only the span with the good trace id is recorded

    @integration
    Scenario: An OTLP/protobuf span whose trace id is empty or all zeros is refused while its neighbours are recorded
      Given an OTLP/protobuf batch holding a span with a good trace id, a span with no trace id bytes and a span whose trace id is sixteen zero bytes
      When the batch is exported
      Then the answer is 200 and reports both bad spans as rejected
      And only the span with the good trace id is recorded

    @unit
    Scenario: An OTLP trace id that is not hex, is base64 or has another length is still accepted
      Given spans whose trace ids are "trace-1", a base64 id, a sixteen-character hex id and "0"
      When they are exported
      Then every one of them is recorded

    @unit
    Scenario: A batch refusing thousands of spans still answers with a short error message
      Given a batch of thousands of spans whose trace id is all zeros
      When the batch is exported
      Then the error message names the reason once with the number of spans
      And it stays within a fixed length

  Rule: The REST endpoints refuse the request

    @integration
    Scenario: A collector request whose trace id is blank or holds a NUL byte is refused
      When a trace is posted to the collector with a trace id that is only spaces, or holds a NUL byte
      Then the collector answers 400 naming why
      And nothing is recorded

    @integration
    Scenario: A collector request with one span whose own trace id is empty is refused
      Given a collector body with no trace id of its own, whose first span names a good trace and whose second span's trace id is empty
      When it is posted
      Then the collector answers 400 naming why
      And nothing is recorded

    @unit
    Scenario: A collector trace id made of zeros is still accepted
      When a trace is posted to the collector with the trace id "0"
      Then it is accepted

    @unit
    Scenario: A tracked event whose trace id is blank or holds a NUL byte is refused
      When an event is tracked against a trace id that is only spaces, or holds a NUL byte
      Then it is refused as an invalid tracked event
      And no span is recorded

    @unit
    Scenario: Metadata cannot be written to a trace id that is blank or holds a NUL byte
      When metadata is written to a trace id that is only spaces, or holds a NUL byte
      Then it is refused as invalid input
      And no span is recorded

    @unit
    Scenario: Another module cannot record a span under a blank or NUL trace id
      When another module records a span, or a captured span, whose trace id is empty or holds a NUL byte
      Then it is refused as invalid input
      And no span is recorded

  Rule: One rule decides, and every refusal is visible

    @unit
    Scenario: The rule refuses only ids that name no trace
      Then an id that is empty, only whitespace, or holds a NUL byte anywhere is refused at every entry
      And the all-zero OpenTelemetry id is refused only where OpenTelemetry defines it
      And any other id is accepted

    @unit
    Scenario: Each refused request is logged once with its counts by reason
      When a request carries spans refused for their trace id
      Then one warning names the entry, the project and how many spans each reason refused
