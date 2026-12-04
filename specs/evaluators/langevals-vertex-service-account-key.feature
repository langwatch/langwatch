Feature: Evaluator calls to Vertex AI take a service account key
  As someone running an evaluator on a Vertex AI model
  I want a credential that is not a service account key refused by name
  So that the evaluation says what to fix instead of failing inside the provider client

  # The Vertex AI provider documents a Google Cloud service account key
  # (docs/ai-gateway/providers/vertex.mdx). Other Google credential files fail,
  # or behave differently, once the call is under way. Same check as the
  # model provider form and the gateway.
  #
  # Bindings:
  #   services/langevals/langevals_core/langevals_core/litellm_patch.py
  #   services/langevals/langevals_core/tests/test_vertex_service_account_key.py
  #   services/langevals/langevals_core/tests/test_retry_policy.py

  @unit
  Scenario: A Vertex credential that is not a service account key is refused before the call
    Given an evaluator call to a Vertex AI model
    And its credential is JSON that is not a service account key, an OAuth client file or a key naming a token endpoint other than Google's
    When the evaluator asks the model
    Then the call is refused with an error naming the service account key
    And nothing is sent to the provider

  @unit
  Scenario: The server's own Vertex credential is held to the same rule
    Given the server's own Google credential is not a service account key
    And an evaluator call to a Vertex AI model that carries no credential of its own
    When the evaluator asks the model
    Then the call is refused with an error naming the service account key

  @unit
  Scenario: A service account key reaches the provider
    Given an evaluator call to a Vertex AI model
    And its credential is a service account key naming either of Google's token endpoints, or leaving the field out
    When the evaluator asks the model
    Then the key is passed to the provider unchanged

  @unit
  Scenario: A refused Vertex credential is answered without retrying
    Given an evaluator whose Vertex credential is refused
    When the evaluation runs
    Then the evaluator answers the error once, without asking again
