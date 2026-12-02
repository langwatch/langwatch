Feature: The PII evaluator and guardrail run on the LangWatch PII model

  As an organization that uses the PII Redaction Model for Strict trace redaction
  I want the PII evaluator and the PII guardrail to detect with the same model
  So that a check finds what Strict redaction finds, and is billed the same way

  ADR-211. The evaluation module asks data-privacy's `evaluatePiiOnModel` for each
  `presidio/pii_detection` call. data-privacy routes it as it routes a Strict batch (ADR-201:
  the model flag, then the licence self-hosted or the free list and an admin's acceptance on
  Cloud), calls the model, and records the answered call as a priced fact at the PII rate.
  Anything it does not answer goes to Presidio in langevals, exactly as before, at no charge.

  Rule: An organization routed to the model is detected and billed by the model

    @unit
    Scenario: A routed organization's evaluator text is answered by the model and billed per character
      Given a Cloud organization with the PII redaction model flag whose admin accepted the price
      When the PII evaluator checks a text of 40 characters
      Then the model answers the check
      And one priced fact of 20,000 nano dollars is recorded for the organization and the project
      And Presidio is not called

    @unit
    Scenario: A free-list organization's evaluator call is recorded at price zero
      Given a Cloud organization with the PII redaction model flag on the free list
      When the PII evaluator checks a text
      Then the model answers the check
      And one priced fact is recorded with a price of zero and our cost kept

    @unit
    Scenario: Two checks of the same text are billed as two calls
      Given a Cloud organization routed to the PII redaction model
      When the PII evaluator checks the same text twice
      Then two priced facts with different request ids are recorded

    @unit
    Scenario: The evaluator's own entities and threshold are what the model is asked for
      Given a Cloud organization routed to the PII redaction model
      When the PII evaluator checks a text with only email addresses enabled and a threshold of 0.8
      Then the model is asked for email addresses only, at a threshold of 0.8

  Rule: Anything the model does not answer stays on Presidio and is not billed

    @unit
    Scenario: An organization without the model flag stays on Presidio
      Given an organization without the PII redaction model flag
      When the PII evaluator checks a text
      Then data-privacy answers that the check is not routed
      And nothing is recorded

    @unit
    Scenario: A Cloud organization whose admin did not accept the price stays on Presidio
      Given a Cloud organization with the PII redaction model flag and no acceptance
      When the PII evaluator checks a text
      Then data-privacy answers that the check is not routed
      And nothing is recorded

    @unit
    Scenario: A model failure falls back to Presidio and is not billed
      Given a Cloud organization routed to the PII redaction model
      And the model fails the call
      When the PII evaluator checks a text
      Then data-privacy answers that the check is not routed
      And nothing is recorded

    @unit
    Scenario: A text over the model's one-call cap stays on Presidio
      Given a Cloud organization routed to the PII redaction model
      When the PII evaluator checks a text of more than 8,000 characters
      Then data-privacy answers that the check is not routed without calling the model

  Rule: Callers see the same result shape whichever service answered

    @unit
    Scenario: A model answer is shaped as the Presidio evaluator's result
      Given the model found a phone number and an email address in the evaluated input and output
      When the evaluation runs
      Then the result is processed, failed, with a score of 2
      And its details name each finding with its likelihood
      And its raw response carries the findings and the anonymized text
      And langevals is not called

    @unit
    Scenario: A clean model answer passes with a score of zero
      Given the model found nothing in the evaluated text
      When the evaluation runs
      Then the result is processed, passed, with a score of zero and no details

    @unit
    Scenario: A check the model does not answer runs on Presidio as before
      Given data-privacy answers that the check is not routed
      When the evaluation runs
      Then langevals runs the Presidio evaluator with the same data and settings
      And its result is returned unchanged

    @unit
    Scenario: An empty input and output never reach the model
      Given an evaluation whose input and output are both empty
      When the evaluation runs
      Then the model is not asked
      And langevals answers it as before

    @unit
    Scenario: A model answer still re-fails on values redacted at ingestion
      Given the model found nothing in a text that holds a PII marker written at ingestion
      When the evaluation runs
      Then the result fails, counting the marker

  Rule: Guardrails take the same route

    @unit
    Scenario: A PII guardrail check runs on the model for a routed organization
      Given a Cloud organization routed to the PII redaction model
      When the gateway or the API runs a PII guardrail check
      Then the model answers the check and the call is billed
