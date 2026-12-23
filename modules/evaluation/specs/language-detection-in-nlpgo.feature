Feature: Language detection runs in the NLP service

  As a team that checks the language its agent answers in
  I want language detection to keep working the way it does today
  So that my evaluations and guardrails need no change when langevals goes away

  ADR-279. `lingua/language_detection` keeps its type, settings and results. Evaluation posts it to
  nlpgo at `LANGWATCH_NLP_SERVICE`. langevals answers only where nlpgo has no route for it. What the
  check itself answers is in `specs/nlp-go/language-detection.feature`.

  Rule: nlpgo answers, with nothing for the customer to set up

    @unit
    Scenario: Language detection runs in nlpgo with no model provider
      Given a project with no model provider
      When language detection runs with its stored settings
      Then nlpgo is sent the input, the output and the settings, with the internal secret
      And its result is the evaluation's result
      And langevals is not called

    @unit
    Scenario: The result does not say which service ran it
      When language detection runs in nlpgo, and again in langevals
      Then neither result names the service that answered
      And the log names the service, the project and the nlpgo version, and never the texts

  Rule: langevals answers only where nlpgo cannot

    @unit
    Scenario: An nlpgo without the route hands the check to langevals
      Given an nlpgo older than the language detection route
      When language detection runs
      Then nlpgo is asked once, and langevals answers with its own settings

    @unit
    Scenario: A server with no NLP service uses langevals
      Given no NLP service is configured
      When language detection runs
      Then langevals answers

    @unit
    Scenario: Another failure of nlpgo does not move the check to langevals
      When nlpgo refuses the secret, times out, cannot be reached or a proxy answers 502
      Then the evaluation fails with the same error a langevals failure gives
      And langevals is not called
