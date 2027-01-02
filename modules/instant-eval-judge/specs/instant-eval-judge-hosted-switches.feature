Feature: An organization can be kept on one hosted model, or off all of them

  As a LangWatch operator
  I want two switches per organization over LangWatch's hosted judge models
  So that an organization whose contract names the providers that may read its text is held to it

  instant_evals_hosted_classifier_only keeps an organization on the single hosted classifier, and
  instant_evals_hosted_disabled takes it off every hosted model. Both are off for everyone by
  default. The judge reads them on every call that would reach a hosted model, so no door can
  forget them: evaluators, guardrails, online evaluations, runs, judged queries, scenarios, the
  LangWatch models API and calls through a license. An own decision model answers to neither.

  LangWatch PII Redaction is not covered by either switch. It is LangWatch's own model on
  LangWatch's own servers, with no outside provider, and it has its own settings. A PII call on the
  LangWatch models API, a PII evaluator or guardrail and the redaction of traces run as before.

  A server keeps each flag for up to 5 seconds. To move an organization from one switch to the
  other, turn the new one on, wait a minute, then turn the old one off; both may be on.

  Rule: An organization kept on the hosted classifier is never routed

    @unit
    Scenario: The classifier-only switch is off unless set for an organization
      When the flag registry is read
      Then instant_evals_hosted_classifier_only is a product flag, off by default

    @unit
    Scenario: A routed judge call is answered by the hosted classifier
      Given an organization kept on the hosted classifier
      When a judge call arrives with a route
      Then the hosted classifier answers it and no other model is called
      And it is charged the classifier's flat price
      And the answer says its route was dropped

    @unit
    Scenario: A routed run or judged query is answered by the hosted classifier
      Given an organization kept on the hosted classifier
      When a run or a judged query classifies a text with a route
      Then the hosted classifier answers it and no other model is called

    @unit
    Scenario: The install's default route never reaches another model
      Given an install that sends a call with no route on a default route
      And an organization kept on the hosted classifier
      When it asks for a judge call or a classify, with a route or without one
      Then the hosted classifier answers it and no other model is called

    @unit
    Scenario: A run that loses its route keeps its cost ceiling
      Given an organization kept on the hosted classifier
      And a run, judged query or judge call that sends a route and a cost ceiling
      When it classifies a text
      Then the classifier's worst case is held on the ceiling before the send, and settled at its cost
      And an answer whose body or usage was lost keeps the whole hold, skipped or thrown
      And a send the ceiling has no room for is skipped as query_cost_ceiling and never sent

    @unit
    Scenario: What only an LLM answers is refused
      Given an organization kept on the hosted classifier
      When it asks LangWatch Judge, a scenario judgement or a JSON schema an LLM must write
      Then the call is refused as instant_eval_hosted_classifier_only
      And nothing is sent and nothing is charged

    @unit
    Scenario: Without a hosted classifier in the route table every call is refused
      Given a route table that names no hosted classifier
      And an organization kept on the hosted classifier
      When a judge call arrives
      Then it is refused as instant_eval_hosted_classifier_only and nothing is sent

    @unit
    Scenario: A run and an evaluator of the organization are priced unrouted
      Given an organization kept on the hosted classifier with every routing flag on
      When a run, a judged query or an evaluator asks whether it is routed
      Then it is not

    @unit
    Scenario: A search key does not route its search bar sentences
      Given the search bar has a gateway key of its own
      And an organization kept on the hosted classifier
      When it types a sentence in the search bar
      Then the hosted classifier answers it and the search key is never used

  Rule: An organization with the hosted models off reaches none of them

    @unit
    Scenario: A sentence typed in the search bar calls no model
      Given the search bar has a gateway key of its own
      And an organization with LangWatch's hosted models switched off, or with both switches on
      When it types a sentence in the search bar
      Then it is skipped with nothing sent, so the search goes on without a classification

    @unit
    Scenario: Every hosted judge call is refused by name
      Given an organization with LangWatch's hosted models switched off
      When a judge call, a completion or a scenario judgement arrives
      Then it is refused as instant_eval_hosted_disabled
      And the message says to contact LangWatch or use a model of its own
      And nothing is sent and nothing is charged

    @unit
    Scenario: Off wins over classifier only
      Given an organization with both switches on
      When a judge call arrives
      Then it is refused as instant_eval_hosted_disabled

    @unit
    Scenario: An own decision model still answers
      Given an organization with LangWatch's hosted models switched off
      When a judge call names the organization's own decision model
      Then the own model answers it and no switch is read

  Rule: A license key with no project answers to its organization's switches

    @unit
    Scenario: A call through a license key that names no project is still judged
      Given a license key with no project, in an organization with no switch on
      When it asks for a classification
      Then the hosted model answers it

    @unit
    Scenario: A call through a license key that names no project obeys the switches
      Given a license key with no project, in an organization with a switch on
      When it asks for a classification
      Then the switch applies as it does to a project's call

  Rule: A switch that cannot be read is never taken as off

    @unit
    Scenario: A judge call is refused while a switch cannot be read
      Given the organization's switches cannot be read
      When a judge call, a completion, a scenario judgement or a classify arrives
      Then it is refused as instant_eval_hosted_unreadable, to be retried
      And nothing is sent and nothing is charged
      And an unmetered classify answers a skip marked as unsent, so a run's page can ask again

    @unit
    Scenario: A scenario run on LangWatch Judge is told to retry while a switch cannot be read
      Given an organization with LangWatch Judge (preview) released
      And one of its two switches cannot be read
      When a scenario run asks whether LangWatch Judge may judge
      Then the answer is unavailable, to be retried, and not a refusal

  Rule: Each door says why

    @unit
    Scenario: The LangWatch models API names the switch
      When the judge refuses a LangWatch models API call for a hosted model switch
      Then the call answers 403 with hosted_models_disabled or hosted_model_restricted
      And a switch that could not be read answers 503, to be retried

    @unit
    Scenario: A scenario run on LangWatch Judge is refused before it starts
      Given an organization with LangWatch Judge (preview) released
      And one of the two switches on for it
      When a scenario run asks whether LangWatch Judge may judge
      Then it may not, and the message names the reason

    @integration
    Scenario: A guardrail that judged nothing answers an error, never a verdict
      Given an organization with LangWatch's hosted models switched off
      When a guardrail check on a hosted model runs
      Then its result is an error naming instant_eval_hosted_disabled, with no verdict
      And whether traffic passes follows the guardrail's own rule for a check that could not run

  Rule: The switches never stop personal data from being masked

    Background:
      Given an organization with hosted models off, on the hosted classifier only, or both

    @integration
    Scenario: Strict keeps masking spans and logs with the detector it uses by default
      Given its PII level is Strict and it is not on LangWatch's own PII model
      When a span and a log with a name, an email address and a card number arrive
      Then all three are masked in what is stored
      And the check inside LangWatch did it: neither the PII model nor Presidio was sent the text

    @integration
    Scenario: Strict keeps masking spans and logs with LangWatch's own PII model
      Given its PII level is Strict and it is on LangWatch's own PII model
      When a span and a log with a name, an email address and a card number arrive
      Then all three are masked in what is stored
      And the PII model was sent the text and Presidio was not

    @integration
    Scenario: Strict turned on for the first time under a switch masks what arrives next
      Given its PII level was never set, so names are stored and email addresses are masked
      When Strict is turned on
      Then the name is masked too in the next span and the next log

    @integration
    Scenario: A PII evaluator and a PII guardrail still find personal data
      Given it is on LangWatch's own PII model
      When a PII evaluator and a PII guardrail check a text with a name
      Then the evaluator does not pass and the guardrail blocks the call
      And the guardrail allows a text without personal data

    @integration
    Scenario: The rules on who pays change nothing about masking under a switch
      Given it is on the free plan, accepted the PII model's price, and has neither credits nor a bill to charge
      And the flags that ask who pays for PII checks, Strict and model calls are on
      When a span and a log with a name, an email address and a card number arrive
      Then all three are masked in what is stored, by the default detector
      And a PII evaluator is refused for want of a paid plan, with a switch or without one
