Feature: A trace summary holding half an emoji is stored rather than lost
  Text cut in the middle of an emoji ends in half of a UTF-16 surrogate pair. ClickHouse refuses
  a JSON insert that holds one. A single summary's insert does not wait for its flush, so the
  refusal reached nobody and the summary was missing. The routed client now replaces the half
  with U+FFFD in every insert (specs/clickhouse/single-client-access.feature).

  @integration
  Scenario: A summary whose text holds half an emoji reads back
    Given trace summaries whose input or output holds half an emoji at its end, in its middle,
      before a quote, or as the second half alone
    And a trace summary whose error message and attribute hold one
    When each is stored, alone and in a batch
    Then each summary reads back with the replacement character for the half
    And every whole emoji in the same text is unchanged
