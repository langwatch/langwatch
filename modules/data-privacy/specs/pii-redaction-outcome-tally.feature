Feature: PII redaction model outcomes are tallied per day and organization
  Every Strict batch routed to the PII redaction model ends as answered ("ok"), held from an
  earlier answer ("held"), or as a fallback to Presidio with its reason. data-privacy tallies
  those outcomes per UTC day, organization and outcome in its own table, so staff can read how
  often the model fell back without the metrics backend. Counts only: never a text or a finding.
  Each process sums its outcomes in memory and adds them to the table in one write per flush,
  and once more when it stops cleanly. An error or unplaceable fallback is tallied with its
  detail joined to the reason ("error-http_5xx", "unplaceable-rebuild").

  The same flush adds each batch's sizes to a usage table keyed by day, organization, use and
  outcome: texts, characters, planned model calls, texts and split calls held from earlier
  answers, and batches over 8,000 characters. Its uses are "trace_masking" (a Strict span),
  "evaluator" (one PII evaluator check), "guardrail" (one guardrail check), "gateway" (one
  /v1/pii call) and "presidio" (a redaction batch Presidio read, whose outcome is its PII level
  and why the model did not clear it). A refused check or call is counted under its reason. Only trace masking rows reach
  the outcome table, which keeps its meaning for the staff fallback read. Sizes count from the release that
  added the usage table; days before it have no usage rows.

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

  @unit
  Scenario: Each batch's sizes are tallied per day, organization, use and outcome
    Given ACME's Strict batches answered whole, answered in split calls, held, and fallen back
    And one ACME evaluator check timed out
    When data-privacy reads the usage
    Then each use and outcome row sums its batches, texts, characters, calls, held texts, held calls and oversized batches
    And the outcome rows count only the Strict batches

  @unit
  Scenario: An answered split span is tallied with its calls and as oversized
    Given a Strict span of 12,000 characters the model answers in several split calls
    When the span is cleared
    Then it is tallied once as "ok" with its characters, its number of calls and one oversized batch

  @unit
  Scenario: An evaluator check is tallied apart from trace masking
    Given a paid organization's evaluator check answered by the model
    When data-privacy reads the usage
    Then it holds one "evaluator" batch with the text's characters and one call
    And the Strict outcome rows hold nothing

  @unit
  Scenario Outline: A batch Presidio reads says why the model did not clear it
    Given a redaction batch of a project whose PII level is <level>
    And the model leaves it because <cause>
    When Presidio reads the batch
    Then it is tallied once with the level "<level>" and the reason "<reason>"

    Examples:
      | level      | cause                                 | reason           |
      | custom     | the level is not Strict               | level_not_strict |
      | unresolved | the policy could not be read          | level_unresolved |
      | strict     | the batch is too long and is not split | too_long         |
      | strict     | the model call failed                 | error            |

  @unit
  Scenario: A batch Presidio reads is tallied per organization, level and reason
    Given Presidio read two batches of ACME's project for a custom PII level
    When data-privacy reads the usage
    Then it holds one "presidio" row with the outcome "custom:level_not_strict", both batches, their texts and characters
    And the Strict outcome rows hold nothing

  @unit
  Scenario: A Presidio batch whose organization cannot be read is left out of the tally
    Given a batch with no project, and one whose project cannot be read
    When Presidio reads them
    Then nothing is tallied and neither count throws

  @integration
  Scenario: The usage rows sum sizes per day, organization, use and outcome
    Given a flush wrote ACME's Strict "ok" sizes and an evaluator "timeout" on one day
    When a second flush adds the same Strict sizes
    Then the Strict row holds both flushes' sizes and the evaluator row is unchanged
    And only the Strict batches reached the outcome row
