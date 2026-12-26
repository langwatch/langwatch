Feature: Erasure ops functions
  Staff find rows that finished GDPR erasure requests left behind and file the same erasure again
  for one organization. They also find the requests that failed, and retry one. Outputs carry ids,
  counts, module names and times only. The counting, the repeat and the retry are the trace
  module's (modules/trace/specs/trace-removal.feature). ADR-202, ADR-217.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organizations "ACME" and "Globex" exist

  @integration
  Scenario: platform.erasure_leftovers lists only the organizations with rows left
    Given a finished erasure request of ACME left rows of two traces in two projects
    And Globex's finished erasures left none
    And a redeemed "ops:read" session naming "platform.erasure_leftovers"
    When the agent calls it
    Then it answers ACME only, with the traces checked, the traces left and their rows
    And no erasure is filed

  @integration
  Scenario: platform.erasure_leftovers says when an organization was not checked to the end
    Given ACME has more erased traces than one answer checks, and the ones checked are clean
    When the agent calls "platform.erasure_leftovers"
    Then ACME is answered as not complete

  @integration
  Scenario: traces.repeat_erasures only counts unless asked to start
    Given a redeemed "org:support" session on ACME naming "traces.repeat_erasures"
    When the agent calls it with no start
    Then it answers the rows left per project and the traces per finished request
    And trace was asked about ACME only, and to file nothing
    And a "staffAccess.write" row naming the function is in ACME's audit log

  @integration
  Scenario: traces.repeat_erasures files the erasures again after its audit row
    Given a redeemed "org:support" session on ACME naming "traces.repeat_erasures"
    When the agent calls it with start for one of ACME's projects
    Then ACME's audit row is written before trace is asked to file the erasures
    And it answers the new request beside the one it repeats

  @integration
  Scenario: traces.repeat_erasures goes on from a cursor of any length
    Given ACME has more erased traces than one answer checks, and the last one checked has a long ID
    When the agent calls "traces.repeat_erasures" with the nextCursor it was answered
    Then the call is accepted and trace is asked to go on from there

  @integration
  Scenario: traces.repeat_erasures refuses a project of another organization
    Given a redeemed "org:support" session on ACME naming "traces.repeat_erasures"
    When the agent calls it with start for a project of Globex
    Then it is refused with "staff_function_not_found"
    And trace is asked nothing

  @integration
  Scenario: traces.repeat_erasures is reached only by an org:support approval
    When an agent asks for "org:metadata", "org:content" or "ops:read" naming "traces.repeat_erasures"
    Then each request is refused with "staff_function_scope_mismatch"

  @integration
  Scenario: platform.failed_erasures lists only the organizations with a failed request
    Given an erasure request of ACME reads failed because evaluation gave up on two parts
    And Globex has no failed request
    And a redeemed "ops:read" session naming "platform.failed_erasures"
    When the agent calls it
    Then it answers ACME only, with the request, its times, its retries, the project and "evaluation"
    And no request is retried

  @integration
  Scenario: platform.failed_erasures counts the requests it does not name
    Given 21 erasure requests of ACME read failed
    When the agent calls "platform.failed_erasures"
    Then it names the oldest 20 and counts 21

  @integration
  Scenario: traces.retry_erasure retries the failed request after its audit row
    Given a redeemed "org:support" session on ACME naming "traces.retry_erasure"
    When the agent calls it with ACME's failed request
    Then ACME's audit row is written before trace is asked to retry
    And trace is given the operator who approved the session as the person who retries
    And it answers how many parts are retried

  @integration
  Scenario: traces.retry_erasure refuses a request of another organization
    Given a redeemed "org:support" session on ACME naming "traces.retry_erasure"
    When the agent calls it with a request of Globex
    Then it is refused with "staff_function_not_found"

  @integration
  Scenario: traces.retry_erasure is reached only by an org:support approval
    When an agent asks for "org:metadata", "org:content" or "ops:read" naming "traces.retry_erasure"
    Then each request is refused with "staff_function_scope_mismatch"
