Feature: Log ops functions
  platform.logs and org.logs answer how often the platform logged one of its own messages, when,
  and for which project, so an agent can say when events were kept for re-drive without a log
  viewer. The message comes from a closed list. The app sends the log reader ids and times, never a
  query, and gets counts back, never a line.
  ADR-202, amendment 2026-12-24.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: platform.logs answers when and for which project a message was logged
    Given a redeemed "ops:read" session naming "platform.logs"
    And the log reader counts "handoff_kept_for_redrive" for two projects
    When the agent calls "platform.logs" for it between two times, by tenant and reason
    Then the log reader is asked for that message id, whole hours, and those fields, with the token of the mounted file
    And it answers the records of each project and reason, most first, with the buckets that hold one
    And an answer cut at the limit says it is truncated and names no next page

  @integration
  Scenario: A project the platform does not hold is not named
    Given the log reader answers an id no organization or project has, and a value that is a sentence
    When the agent calls "platform.logs"
    Then the id reads "unknown" and the sentence reads "other"
    And every unknown project is one group, added up before the groups are ranked and limited

  @integration
  Scenario: org.logs counts the approved organization's projects only
    Given a redeemed "org:metadata" session for ACME naming "org.logs"
    When the agent calls "org.logs" by projection
    Then the log reader is asked with ACME's id and project ids, and by tenant too
    And a group of another organization's project in the answer is left out of the counts

  @integration
  Scenario: org.logs refuses a project of another organization
    Given a redeemed "org:metadata" session for ACME naming "org.logs"
    When the agent calls "org.logs" for a project of Globex
    Then it refuses "staff_function_not_found" and the log reader is not asked

  @integration
  Scenario: org.logs asks for one project when the organization has over 100
    Given ACME holds 101 projects
    When the agent calls "org.logs" without a projectId
    Then it refuses "staff_function_bad_input"
    And with a projectId it answers that project's counts

  @integration
  Scenario: The log functions take nothing outside their lists
    When the agent calls "platform.logs" with a message, field, service, level, step or parameter that is not listed
    Then it refuses "staff_function_bad_input" and the log reader is not asked

  @unit
  Scenario: A log range is whole buckets of at most 7 days in the last 90
    When a range is read
    Then it is widened to whole buckets
    And a range that is empty, in the future, over 7 days, over 90 days old or over 1000 buckets is refused

  @unit
  Scenario: Groups that differ only in a field not asked for are added up
    Given two groups of one projection for two projects
    When they are read by projection
    Then they are one group whose buckets are summed

  @integration
  Scenario: The log functions answer not configured without a log reader
    Given the deployment names no log reader, or no token file
    When the agent calls "platform.logs"
    Then it refuses "staff_observability_not_configured" for the store "logs"

  @integration
  Scenario: A log reader without the route answers unsupported
    Given a log reader of an earlier version, which answers 404
    When the agent calls "platform.logs"
    Then it refuses "staff_observability_store_unavailable" with the reason "unsupported"

  @integration
  Scenario: The log reader's token is read again for every call
    Given the token file is replaced between two calls
    When the agent calls "platform.logs" twice
    Then the second call carries the new token
    And without the file it refuses with the reason "unauthenticated" and the log reader is not asked

  @integration
  Scenario: The log reader's redirects and words go nowhere
    When the log reader redirects, fails, refuses, or answers what is not counts
    Then it refuses "staff_observability_store_unavailable" by reason, without the reader's words
    And no redirect is followed

  @integration
  Scenario: One log read runs at a time for a session, and a caller that leaves stops it
    Given a log read that has not answered
    When the same session calls "platform.logs" from another process
    Then it refuses "staff_observability_busy"
    And when the first caller goes away its read stops with the reason "cancelled"

  @unit
  Scenario: Every listed message is one the code writes
    When each listed text is looked for in the file that logs it
    Then it is there word for word

  @unit
  Scenario: The log reader's address is an origin and its token file an absolute path
    When the settings are read
    Then an address with a path, a query or a user is refused, and so is a relative token file
