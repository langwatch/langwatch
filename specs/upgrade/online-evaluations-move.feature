Feature: Online evaluations move to engines and queries on upgrade
  A self-hosted install upgrading from the previous release holds evaluators with no stored
  engine and online evaluations with preconditions and no query. The worker's two tenant steps
  (evaluator:move-to-engines, monitor:move-to-queries) leave every langevals evaluator moved or
  left with a reason, and every online evaluation's query mapped or left with a reason. ADR-274.
  An organization that finished both on an earlier release gets the judges of the evaluators retired
  since from monitor:move-retired-evaluators (ADR-286) and monitor:move-dropped-evaluators (ADR-288).

  Background:
    Given a self-hosted install whose project holds one online evaluation per langevals evaluator type
    And online evaluations with conditions, at conversation level and as a guardrail
    And the PII model is set up but the install holds no Enterprise licence

  @integration
  Scenario: Every langevals online evaluation is moved or left with a reason on upgrade
    When the worker runs both tenant steps for the organization
    Then no project is held, and the organization ends migrated with no hold, since PII detection waits on a licence
    And every evaluator is moved, already moved or left with a known reason
    And a RAGAS check keeps its id, which LangWatch answers itself, so it has no move to report (ADR-286)
    And each language detection check is now a yes or no question that names its language, from its settings or its online evaluation (ADR-286)
    And every online evaluation stays enabled, but PII detection is switched off
    And every trace-level one, and the conversation-level one with a supported idle timeout, gets a query and keeps its conditions
    And the guardrail and the conversation-level one with no idle timeout are left with a known reason

  @integration
  Scenario: A second pass of both online evaluation move steps changes nothing
    Given the worker ran both tenant steps for the organization
    When the worker runs both tenant steps again
    Then no evaluator is moved again and no query is written again
    And every online evaluation and evaluator version is as the first pass left it

  @integration
  Scenario: Language checks move in an organization that finished both steps before
    Given the worker ran both tenant steps for the organization
    And a language detection check they did not move
    When the worker runs "monitor:move-retired-evaluators" for the organization
    Then the check is a yes or no question that names its language, and its online evaluation names the judge

  # Automatic waits finish the organization with their reasons; a later pass re-checks them (ADR-274).
  @integration
  Scenario: An organization whose evaluations wait on the install finishes, and a later pass moves them
    Given the worker ran both tenant steps for the organization
    Then both steps record the organization migrated with no hold, never read as failed a day later
    And the report lists each evaluation left with its reason, PII detection with "pii_model_unavailable"
    And both steps are settled in the ledger and the upgrade status does not read as still waiting
    When an Enterprise licence is stored for the organization
    And the worker runs both tenant steps again
    Then PII detection is moved to the specialised engine
