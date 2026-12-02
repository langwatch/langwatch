Feature: Evaluator failures classify to named error codes without leaking server details
  As an operator or customer reading evaluator failure breakdowns
  I want common langevals, judge-model, provider, and workflow-evaluator failures to map to named error codes
  So that evaluator crashes, model configuration errors, and workflow timeouts are distinguishable instead of landing in "other"

  @regression @unit
  Scenario: A langevals 500 response classifies as evaluator_internal_error
    Given a stored evaluator error from a 500 response
    When the error message is classified
    Then the error code is "evaluator_internal_error" and not "other"

  @regression @unit
  Scenario: A judge answer without a verdict tool call classifies as judge_no_verdict
    Given a stored evaluator error from a judge model that answered without a verdict function call
    When the error message is classified
    Then the error code is "judge_no_verdict"

  @regression @unit
  Scenario: Missing models and unsupported tool calls classify as model_not_found and invalid_request
    Given stored evaluator errors for a missing model and a model that does not support tools
    When each error message is classified
    Then the missing model classifies as "model_not_found"
    And the unsupported tool call classifies as "invalid_request"

  @regression @unit
  Scenario: Invalid evaluator results and generic workflow failures classify to named codes
    Given stored evaluator errors for invalid results and a generic workflow failure
    When each error message is classified
    Then the invalid results message classifies as "evaluator_invalid_result"
    And the generic workflow failure classifies as "workflow_execution_failed"

  @regression @unit
  Scenario: Workflow evaluator failures preserve a safe category without leaking exception text or stacks
    Given workflow evaluator runs that fail from a timeout, an unavailable engine, an invalid result, or a local error with a server path
    When each failure is mapped for storage and display
    Then each stored message carries a safe category that classifies to its named error code
    And no raw exception text, internal address, or server stack path appears in the result

  @regression @unit
  Scenario: TypeScript classifier and ClickHouse SQL expression return identical error codes
    Given representative evaluator error messages across every failure category and fallback
    When classified by evaluatorErrorCodeOf and by the evaluatorErrorCodeSql multiIf expression
    Then both return the exact same error code for every message
