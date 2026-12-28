Feature: Unpriced cost recorded when a trace is folded

  A span whose model no price rule covers costs 0, and a trace total of 0 is
  stored as no cost at all. Without more, "free" and "unpriced" look the same,
  and a trace that is partly priced looks complete. So the fold counts the
  spans it could not price and keeps their model names, on trace_summaries and
  trace_analytics, and LangWatchQL exposes both under the cost permission.

  Traces stored before this was recorded are not backfilled: their count is 0
  and their model list is empty, which means "not recorded", not "fully priced".

  @unit
  Scenario: A span whose model has no price is counted as unpriced
    Given a span with token usage for a model the catalogue does not know
    When the span is folded into its trace
    Then the trace counts one unpriced span
    And the trace lists that model as unpriced

  @unit
  Scenario: A priced span is not counted
    Given a span with token usage for a catalogue model
    When the span is folded into its trace
    Then the trace counts no unpriced span

  @unit
  Scenario: A model priced at zero on purpose is not unpriced
    Given a span whose custom rates are all zero
    When the span is folded into its trace
    Then the trace counts no unpriced span

  @unit
  Scenario: A span with no usage is not unpriced
    Given a span that reports no tokens
    When the span is folded into its trace
    Then the trace counts no unpriced span

  @unit
  Scenario: A redundant usage copy is not counted twice
    Given a span marked to skip token accumulation
    When the span is folded into its trace
    Then the trace counts no unpriced span

  @unit
  Scenario: Unpriced models are kept once each, sorted
    Given a trace with unpriced spans for "zeta-model", "alpha-model" and "zeta-model"
    When the spans are folded
    Then the trace counts three unpriced spans
    And the trace lists "alpha-model" and "zeta-model"

  @unit
  Scenario: The analytics row keeps the unpriced count through a read-back
    Given a trace analytics state with two unpriced spans
    When it is written as a row and read back
    Then the state still counts two unpriced spans and lists their model

  # A voice session that closed with no usage report has no cost to price. Its
  # span says so, and the trace must not read as a call that cost nothing.

  @unit
  Scenario: A voice session with no usage reported marks its trace
    Given a span of a voice session that closed with no usage reported
    When the span is folded into its trace
    Then the trace's attributes say the usage was not reported

  @integration
  Scenario: The trace drawer says when the cost of a voice session is not known
    Given a trace whose voice session closed with no usage reported
    When the trace drawer opens
    Then the header shows the cost as "Not known"

  @integration
  Scenario: The trace drawer keeps the known cost beside the unknown one
    Given a trace with a priced span and a voice session with no usage reported
    When the trace drawer opens
    Then the header shows the known cost
    And it says the cost of the voice session is not known

  @integration
  Scenario: Usage reported late replaces the unknown cost in the trace drawer
    Given a voice session whose usage was reported after it closed
    When the trace drawer opens
    Then the header shows the reported cost and nothing as not known
