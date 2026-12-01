@skills
Feature: Coding agent cost and context skill
  As a developer whose coding agents send telemetry to LangWatch
  I want a skill that reads my own sessions and recommends the settings that cut cost and context
  So that I change the settings my data supports, with the saving I can expect

  # The skill is skills/coding-agent-cost/SKILL.mdx. It ships on the public
  # skills directory and to Langy. Its expected savings come from 105
  # organisations' Claude Code data and from the controlled runs documented in
  # docs/coding-agents/cost-experiments.mdx.

  @unit
  Scenario: The skill is published and ships to Langy
    Given the published skill set
    Then it includes coding-agent-cost as a feature skill
    And the compiled Langy copy of the skill matches its source

  @unit
  Scenario: Every recommendation names its exact settings.json key
    Given the rendered skill
    Then the model upgrade names the "model" setting with the "opus" alias
    And the compaction recommendation names the "autoCompactWindow" setting at 400000
    And the sub-agent model recommendation names the CLAUDE_CODE_SUBAGENT_MODEL variable in the settings.json env block
    And the API-key cache recommendation names the "promptCacheTtl" setting at "1h"

  @unit
  Scenario: Every expected saving says whether it was measured or estimated
    Given the rendered skill
    When each recommendation's saving is read
    Then each one is labelled measured or estimated

  @unit
  Scenario: Subscription users hear about usage, API-key users about cash
    Given the rendered skill
    Then it tells the agent to word a subscription user's saving as usage before plan limits
    And it shows USD to subscription users only as API-equivalent usage
    And it never recommends a five-minute main cache to a subscription user

  @unit
  Scenario: Settings go in settings.json, never in a shell export
    Given the rendered skill
    Then it warns that a settings.json env value overrides a shell export
    And every query it runs reads the coding agent views through langwatch query run

  # Code Mode and rtk were measured in
  # https://langwatch.ai/benchmarks/claude-code-token-tools (one task, 16 Nov 2026).
  @unit
  Scenario: Code Mode is recommended on an eligible Claude Code setup
    Given the rendered skill
    Then it names the CLAUDE_CODE_EXPERIMENTAL_CODE_MODE variable in the user settings.json env block
    And it lists the surface, version, model and connection to check first
    And it gives the measured cost saving with its sample size and a link to the benchmark

  @unit
  Scenario: rtk is recommended when Claude Code cannot use Code Mode
    Given the rendered skill
    Then a failed Code Mode requirement leads to rtk, with its install and init commands
    And it says rtk shortens shell output only and warns about the other rtk

  @unit
  Scenario: Other coding agents get rtk without a measured saving
    Given the rendered skill
    Then every agent other than Claude Code is pointed to rtk with its own init flag
    And it says rtk was not measured on agents other than Claude Code

  @unit
  Scenario: rtk is not recommended to an agent that already uses it
    Given the rendered skill
    Then it checks whether rtk is connected to the agent before recommending it
    And it reports rtk as already in use instead of as a new saving

  @unit
  Scenario: Tracing decides the version Code Mode needs
    Given the rendered skill
    Then it says sessions captured by LangWatch need the version that allows tracing
    And it limits turning tracing off to versions that allow events and metrics
    And it recommends an update or rtk before turning tracing off
    And it names what LangWatch stops receiving when tracing is off

  # A login can read many projects; an org admin's reaches every team's
  # sessions. A server without PR #8550 ignores --project on queries, so the
  # skill narrows inside the statement, which every server honours.
  @unit
  Scenario: One project is narrowed with a TenantId filter in the query
    Given the rendered skill
    Then it tells the agent to add a TenantId filter to every query for one project
    And it takes the project id from LANGWATCH_PROJECT_ID when set, without running whoami
    And it names personal_project.id from langwatch whoami as the user's own project id
    And it tells the agent to ask for the project id when whoami is not logged in or has no personal_project
    And its one-project instruction no longer tells the agent to pass --project
