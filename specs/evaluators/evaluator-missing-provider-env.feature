Feature: An evaluator whose provider setup is missing says what to set
  As someone running an evaluator that calls a provider, such as OpenAI moderation
  I want a run without the provider's key to tell me which key to set
  So that I can fix the setup instead of reading "500 Internal Server Error"

  # An evaluator reads its provider key from the request or from the
  # environment the evaluator service runs in. When neither has it, the
  # service raised past its route and answered 500, the platform retried the
  # call as a server fault, and every run stored "500 Internal Server Error".
  # A missing key is the user's setup, so it answers like any other result.
  #
  # Bindings:
  #   services/langevals/tests/deterministic/test_missing_provider_env.py

  @unit
  Scenario: A run without the provider key answers an error naming the key and the provider
    Given the moderation evaluator and no OPENAI_API_KEY in the request or the environment
    When a batch of two entries is evaluated
    Then the answer is a normal response, not a server error
    And each entry is an error that names OPENAI_API_KEY and OpenAI and says where to set it

  @unit
  Scenario: A missing provider key is not retried
    Given an evaluator whose key is missing
    When the evaluation fails on it
    Then the failure is not retried, since a retry cannot find the key either

  @unit
  Scenario: A run with the provider key in the request is not refused
    Given the moderation evaluator and OPENAI_API_KEY sent with the request
    When an entry is evaluated
    Then no missing key error is answered
