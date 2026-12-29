Feature: The former Azure safety evaluators need the project's own keys
  As a member with a saved "azure/content_safety", "azure/prompt_injection" or "azure/jailbreak" evaluator
  I want it to judge only where the project has its own Azure Safety provider
  So that a check that never judged does not start judging, and costing, on its own

  The ids are retired (ADR-288): new checks use a judge. Where the keys are there, the id runs its
  judge (modules/evaluator/specs/retired-evaluators.feature).

  @integration
  Scenario: An online evaluation by a former Azure id is skipped without the project's keys
    Given an online evaluation that still names one of the "azure/" ids
    And the project has no "azure_safety" model provider configured
    When a trace matches it
    Then the evaluation is reported with status "skipped"
    And the details say where to configure the Azure Safety provider
    And nothing is judged

  @integration
  Scenario: An online evaluation by a former Azure id runs with the project's keys
    Given an online evaluation that still names one of the "azure/" ids
    And the project has an enabled "azure_safety" model provider with both keys set
    When a trace matches it
    Then the evaluation runs
