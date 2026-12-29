Feature: A refused Customer.io or PostHog call reaches our own alerts
  As the team that relies on lifecycle emails and product analytics
  I want a call Customer.io or PostHog refuses counted for our alerts, not only logged
  So that the next wrong or expired key is noticed in minutes, not weeks

  # langwatch/langwatch#10940. The count carries the sink, the path and the status only:
  # never a key, a person or a payload. One series per path and status, so a run of
  # refused calls raises one alert, not one report per call.

  @unit
  Scenario: A Customer.io key Customer.io refuses is counted for our alerts by path and status
    Given Customer.io does not accept nurturing's key
    When nurturing sends a call to Customer.io
    Then one failure is counted under the call's path and the status 401
    And the count names no key and no person

  @unit
  Scenario: Many refused Customer.io calls in a row stay one series
    Given Customer.io does not accept nurturing's key
    When nurturing sends fifty calls in a row
    Then the fifty failures are counted on one series

  @unit
  Scenario: A call Customer.io takes counts nothing
    Given Customer.io takes nurturing's calls
    When nurturing sends a call to Customer.io
    Then no failure is counted

  @unit
  Scenario: A PostHog key PostHog refuses is counted for our alerts by status
    Given PostHog does not accept nurturing's key
    When nurturing's PostHog events are flushed
    Then the refused flush is counted under PostHog's batch path and the status 401

  @unit
  Scenario: Each path's refused-key series is reported at zero before its first refusal
    Given the live channels are built
    Then every Customer.io path and PostHog's batch path report 401 and 403 at zero
    And an alert on the counter's increase sees the first refusal

  @unit
  Scenario: A Customer.io call that gets no answer is counted under its path
    Given Customer.io cannot be reached
    When nurturing sends a call to Customer.io
    Then one failure is counted under the call's path and the status no_answer
