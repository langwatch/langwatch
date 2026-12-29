# See ../adrs/001-log-processing-boundary.md

Feature: Canonical OTLP log processing
  As an OpenTelemetry log producer
  I want logs canonicalised and durably recorded
  So that valid records survive retries and can contribute to traces

  @unit
  Scenario: Valid OTLP logs become canonical durable events
    Given an OTLP log request containing valid records
    When process composition prepares and records the logs
    Then each accepted record has a deterministic 64-hex record ID
    And the pipeline emits `lw.obs.log.record_received` events for the `log` aggregate
    And canonicalLogStorage projects the records to `log_records` and `log_usage_estimates`

  @unit
  Scenario: A protobuf log export is canonicalised like its JSON twin
    Given an OTLP log request sent as protobuf, whose decoded messages are class instances
    When the Log service prepares the request
    Then each record is accepted with its hex wire ids
    And no record is dropped without being counted as a rejection

  @unit
  Scenario: Invalid log siblings use partial success
    Given an OTLP log request containing one valid record, one malformed record, and one record over the 1 MiB canonical payload limit
    When the Log service prepares the request
    Then the valid record is accepted
    And the two invalid records are counted as permanent rejections
    And the response preserves the existing partial-success error mapping

  @unit
  Scenario: Canonical log identity and retries are stable
    Given the same tenant submits the same canonical log record twice
    When durable log processing is retried after a persistence failure
    Then the record ID, event version, aggregate identity, and tenant-scoped idempotency key are unchanged
    And the retry can persist the record without creating a second logical record

  @unit
  Scenario: A result reported again in its request says so
    Given one log request with two results of one evaluation, and results of other evaluations
    When log prepares the request
    Then the first of the two says a later one replaces it
    And every other record says nothing, also a result that names no evaluation id

  @unit
  Scenario: A correlated log contributes to Trace without sharing ownership
    Given a durable canonical log has a valid wire or synthesized trace correlation
    When process composition dispatches its trace contribution
    Then Trace receives only the compact contribution contract
    And Trace owns the trace fold rather than Log owning trace persistence

  @unit
  Scenario: Trace contribution is best effort
    Given a canonical log is accepted and its Trace contribution cannot be delivered
    When the contribution attempt fails
    Then the canonical log event and storage remain durable
    And Log reports no durable-write failure for the accepted record

  @unit
  Scenario: An uncorrelated log does not call Trace
    Given a canonical log has no valid correlation IDs
    When the Log pipeline processes it
    Then the record is stored normally
    And no Trace contribution is requested

  @unit
  Scenario: A log batch refused at shutdown answers unavailable with a warning
    Given shutdown closed queue staging before the canonical batch was sent
    When the log request finishes
    Then it answers unavailable so the sender retries on a serving pod
    And the refusal is logged as a warning, not an error

  @unit
  Scenario: Any other refusal of a log batch stays an error
    Given the queue refuses the canonical batch for another reason
    When the log request finishes
    Then it answers unavailable and the failure is logged at error

  @unit
  Scenario: Dropped content is in no copy of a stored log record
    Given a project whose privacy policy drops a record's prompt
    When the Log service prepares the request
    Then the drop runs before the record is redacted, flattened and canonicalised
    And neither its attributes, its flat attributes nor its canonical payload hold the prompt

  @unit
  Scenario: A log request whose drop rules cannot be read is refused whole
    Given a project whose privacy policy cannot be read
    When a log request arrives
    Then nothing is stored, because the content could be some the project drops
    And it answers unavailable so the sender retries

  @integration
  Scenario: Stored log records are counted by the content fields they hold
    Given a project's log records, some holding a content field, one of them sent twice
    When the records holding a field looked for are counted from a day on
    Then each scope, event and set of fields has its count, its count since the change and its oldest date
    And an entry of a list spelled out by index counts under the list's name
    And a record the drop already ran on, whatever it still holds, one from before that day and another project's are not counted

  @unit
  Scenario: Log records in too many groups are not summed
    Given a project whose log records fall into more than 5,000 groups of scope, event and fields
    When its kept log content is counted
    Then the count is refused, as the sum of a cut list would be too low

  @unit
  Scenario: Kept log content is told apart by who sent it
    Given a coding agent's and another app's log records that hold a dropped field
    When a project's kept log content is counted
    Then each has its own count and oldest date, and records without such a field are in neither
