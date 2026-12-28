Feature: Switching off LangWatch's hosted evaluation models never switches off PII redaction

  Two switches keep an organization off LangWatch's hosted evaluation models:
  instant_evals_hosted_disabled, and instant_evals_hosted_classifier_only, which keeps it on one of
  them. Personal data is still hidden with either on, or both: by the check inside LangWatch and by
  the LangWatch PII Redaction Model. An evaluator's text is still checked too.

  Rule: Personal data is hidden with either switch on, and with both

    @integration
    Scenario: The check inside LangWatch still hides personal data with hosted evaluations off
      Given an organization with one of the two switches on, or both
      And a Strict rule from before, and no accepted price
      When a trace holds a name, a city and an email address
      Then each is hidden

    @integration
    Scenario: Redaction turned on after hosted evaluations went off still hides personal data
      Given an organization with PII redaction off
      And one of the two switches turned on since, or both
      When it sets its PII level to Essential and sends a trace with an email address
      Then the email address is hidden

    @integration
    Scenario: The PII model still redacts with hosted evaluations off
      Given an organization that accepted the price of the PII model, with PII redaction off
      And one of the two switches turned on since, or both
      When it sets its PII level to Strict and sends a trace with a name
      Then the PII model redacts the trace

    @integration
    Scenario: An evaluator's text is still checked with hosted evaluations off
      Given an organization with one of the two switches on, or both
      When an evaluator's text with a name, a city and an email address is checked inside LangWatch
      Then each is a finding
