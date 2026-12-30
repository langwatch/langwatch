Feature: The experiments skill explains its evaluator choice
  As a developer asking a coding agent to set up evals
  I want an experiment over my single-call code with a reason for every evaluator
  So that I get the workflow that fits and can judge the choice

  @unit
  Scenario: Give a reason for every evaluator an experiment uses
    Given an agent has the LangWatch experiments skill
    When it picks evaluators for an experiment
    Then it tells the user in one line why each evaluator fits the application
    And a request to set up evals over one classification call gets an experiment, not a scenario test

  @unit
  Scenario: Record each evaluator result once
    Given an agent has the LangWatch experiments skill
    When it writes the experiment loop
    Then it calls experiment.evaluate once per evaluator and row
    And it does not log the same result again with experiment.log
