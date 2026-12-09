Feature: PII redaction model outcomes are tallied per day and organization
  Every Strict batch routed to the PII redaction model ends as answered ("ok"), held from an
  earlier answer ("held"), or as a fallback to Presidio with its reason. data-privacy tallies
  those outcomes per UTC day, organization and outcome in its own table, so staff can read how
  often the model fell back without the metrics backend. Counts only: never a text or a finding.
  Each process sums its outcomes in memory and adds them to the table in one write per flush,
  and once more when it stops cleanly. An error or unplaceable fallback is tallied with its
  detail joined to the reason ("error-http_5xx", "unplaceable-rebuild").

  @unit
  Scenario: Each routed batch is tallied per day, organization and outcome
    Given the model answers one batch for ACME and another ACME batch falls back with "timeout"
    When the tally flushes
    Then ACME's row for the day holds 1 "ok" and 1 "timeout"

  @unit
  Scenario: The tally writes once per flush, not once per batch
    Given 100 batches for ACME end as "ok"
    When the tally flushes
    Then one write adds 100 "ok" to ACME's row for the day

  @unit
  Scenario: A failed tally write keeps its counts for the next flush
    Given ACME's batches are tallied and the first write fails
    When the tally flushes again
    Then the second write carries the counts of both flushes
    And no redaction failed because of the tally

  @unit
  Scenario: A read of the outcomes waits for every write in flight
    Given one write of ACME's tally is in flight and a newer flush starts another
    When data-privacy reads the outcomes
    Then it reads only after the newer write lands, with the counts of both

  @unit
  Scenario: A fallback's detail is tallied as part of its reason
    Given an ACME batch falls back as "unplaceable" because a piece did not rebuild
    When the tally flushes
    Then ACME's row for the day holds 1 "unplaceable-rebuild"

  @unit
  Scenario: A process that stops cleanly writes its pending tally
    Given ACME's batches are tallied and the next flush is not due yet
    When the process closes data-privacy
    Then one write adds the pending counts
    And closing again writes nothing more
    And a refused write is tried once more, and its counts are abandoned with a warning if that fails too
    And a write that hangs is given up after 5 seconds with one warning
    And a count made after closing starts no flush timer

  @unit
  Scenario: A fallback with no organization is counted only in the metrics
    Given a batch falls back before its organization is known
    When the tally flushes
    Then nothing is written

  @integration
  Scenario: A flush adds to the day's row rather than replacing it
    Given ACME's row for the day holds 3 "timeout"
    When a flush adds 2 "timeout" for ACME on the same day
    Then ACME's row for the day holds 5 "timeout"

  @integration
  Scenario: The outcomes are read per day across organizations over a range
    Given rows for ACME and Globex on two days and one row before the range
    When data-privacy reads the outcomes over the range
    Then it answers the rows of the two days for both organizations and not the earlier one
