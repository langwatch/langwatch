Feature: The evaluations service follows the shared outbound policy on the chart
  As someone running LangWatch on my own cluster,
  I want the evaluations service to read the same outbound policy as the NLP
  service and the gateway,
  so that LLM evaluators only reach the model hosts I mean them to.

  # Cross-references:
  #   charts/langwatch/templates/langevals/deployment.yaml — where it is emitted.
  #   charts/langwatch/tests/langevals-egress.sh — renders the chart and asserts
  #     what reaches the pod.
  #   services/langevals/langevals_core/langevals_core/egress.py — what reads it.

  @e2e
  Scenario: the evaluations service reaches the same model servers as the NLP service by default
    Given langevals is turned on and every other value is the default
    When the evaluations Deployment is rendered
    Then BLOCK_LOCAL_HTTP_CALLS is "false", as on the NLP service
    And no ALLOWED_PROXY_HOSTS is set

  @e2e
  Scenario: blocking private addresses for the install blocks them for evaluators too
    Given the NLP service or the app blocks local addresses, in its security values or its extraEnvs, and langevals sets nothing
    When the evaluations Deployment is rendered
    Then BLOCK_LOCAL_HTTP_CALLS is "true"
    And ALLOWED_PROXY_HOSTS names the hosts both services allow

  @e2e
  Scenario: a block set for the evaluations service alone wins
    Given langevals.security.blockLocalHTTPCalls is set and the NLP service says the opposite
    When the evaluations Deployment is rendered
    Then BLOCK_LOCAL_HTTP_CALLS is what langevals set

  @e2e
  Scenario: the evaluations service reaches the hosts an operator allow-lists
    Given langevals.security.blockLocalHTTPCalls is false and two hosts are allow-listed
    When the evaluations Deployment is rendered
    Then BLOCK_LOCAL_HTTP_CALLS is "false"
    And ALLOWED_PROXY_HOSTS names both hosts

  @e2e
  Scenario: an operator's extraEnvs entry for the outbound policy wins
    Given langevals.extraEnvs sets BLOCK_LOCAL_HTTP_CALLS
    When the evaluations Deployment is rendered
    Then the Deployment carries that one entry and no chart default beside it
