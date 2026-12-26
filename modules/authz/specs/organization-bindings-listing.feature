Feature: Overlapping reads of an organization's access bindings share one query
  Listing every binding of an organization is the heaviest read authz answers.
  When many callers ask at once, the database should not run it once for each.
  A shared answer must still show any access change made before the caller asked.

  @unit
  Scenario: Callers who ask while a listing is running share the next one
    Given a listing of an organization's bindings is running
    When several more callers ask for the same organization's bindings
    Then one more listing runs for all of them

  @unit
  Scenario: The role settings list and other callers share the same listing
    Given a listing of an organization's bindings is running
    When the role settings list and another caller ask for the same organization's bindings
    Then one more listing runs for both of them

  @unit
  Scenario: A caller sees an access change made before it asked
    Given a listing of an organization's bindings is running
    And a binding is revoked while it runs
    When a caller asks for the organization's bindings
    Then the answer does not hold the revoked binding

  @unit
  Scenario: Nothing is kept once a listing has answered
    Given a listing of an organization's bindings has answered
    When a caller asks again
    Then a new listing runs

  @unit
  Scenario: Organizations never share a listing
    Given a listing of one organization's bindings is running
    When a caller asks for another organization's bindings
    Then that organization's own listing runs at once

  @unit
  Scenario: A failed listing does not fail the callers waiting for the next one
    Given a listing of an organization's bindings is running and will fail
    When another caller asks for the same organization's bindings
    Then only the first caller is refused
