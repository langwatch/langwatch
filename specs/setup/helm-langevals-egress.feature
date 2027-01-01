Feature: The evaluations service follows the shared outbound policy on the chart
  As someone running LangWatch on my own cluster,
  I want the evaluations service to read the same outbound policy as the NLP
  service and the gateway, and to be told when a value set for it no longer
  covers the evaluators, which run in the NLP service,
  so that model calls only reach the hosts I mean them to.

  # Cross-references:
  #   charts/langwatch/templates/langevals/deployment.yaml — where it is emitted.
  #   charts/langwatch/tests/langevals-egress.sh — renders the chart and asserts
  #     what reaches the pod.
  #   services/langevals/langevals_core/langevals_core/egress.py — what reads it.

  @e2e
  Scenario: the evaluations service reaches the same model servers as the NLP service by default
    Given the chart's default values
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

  # --- Evaluators run in the NLP service and follow langwatch_nlp.security ---

  @e2e
  Scenario: the notes warn when only langevals or the app blocks private addresses
    Given langevals.security.blockLocalHTTPCalls is true, or the app's extraEnvs block local addresses
    And the NLP service does not block them
    When the chart is installed or upgraded
    Then the notes warn that evaluators can reach private addresses
    And they name langwatch_nlp.security.blockLocalHTTPCalls as the value to set

  @e2e
  Scenario: the notes warn about a host the NLP service does not allow
    Given the NLP service blocks private addresses
    And langevals.security.allowedProxyHosts names a host that langwatch_nlp.security.allowedProxyHosts does not
    When the chart is installed or upgraded
    Then the notes warn that evaluators cannot reach that host
    And they name langwatch_nlp.security.allowedProxyHosts as the list to add it to

  @e2e
  Scenario: the notes warn about an outbound proxy only langevals has
    Given langevals.extraEnvs sets HTTPS_PROXY or HTTP_PROXY and langwatch_nlp.extraEnvs sets neither
    When the chart is installed or upgraded
    Then the notes warn that evaluators do not use the proxy
    And they name langwatch_nlp.extraEnvs as the place to set it

  @e2e
  Scenario: the notes stay quiet when the NLP service covers what langevals sets
    Given the default values, or the same block and hosts under langwatch_nlp.security and langevals.security
    When the chart is installed or upgraded
    Then the notes carry none of these warnings
