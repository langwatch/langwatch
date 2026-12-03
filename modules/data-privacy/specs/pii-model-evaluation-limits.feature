Feature: The PII model's limits and alerts for evaluator, guardrail and API checks

  The PII evaluator and guardrail run on the LangWatch PII model through
  data-privacy (ADR-211). A caller sends a text of any length up to
  1,000,000 characters; splitting it into calls stays inside data-privacy. A
  longer text is refused with an error the caller can act on. A check the
  model could not answer is counted and logged at error with a stable event,
  which the alert matches.

  @unit
  Scenario: A text over 1,000,000 characters is refused as too long
    Given an organization that may run the PII evaluator
    When an evaluator, guardrail or API check sends a text of 1,000,001 characters
    Then it is refused with the code pii_text_too_long, status 413, as the customer's fault
    And the model is not called and nothing is priced

  @unit
  Scenario: A text of exactly 1,000,000 characters is checked
    Given an organization that may run the PII evaluator
    When a check sends a text of 1,000,000 characters
    Then it is split across model calls and answered

  @unit
  Scenario: A check the model did not answer is logged at error for the alert
    Given an organization that may run the PII evaluator
    When the model does not answer a check, for any reason
    Then pii_evaluation_model_failures is incremented with that reason
    And an error line carries the event pii_model_evaluation_failed, the reason, the counts and ids, and no text
