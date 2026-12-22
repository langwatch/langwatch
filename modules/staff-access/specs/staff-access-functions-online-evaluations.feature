Feature: Online evaluation configuration ops function
  A staff session finds out why an online evaluation judges nothing, or which judge models an
  organization's evaluations call, without opening customer content. The function answers each
  online evaluation's settings as codes, numbers and field paths: never its name, its prompt, its
  query or precondition text, or a key. Words the product writes leave as written; anything a
  customer could have typed leaves as `other:` and a digest. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: org.online_evaluations answers each online evaluation's configuration
    Given ACME's project has an enabled LLM judge evaluation with a query, a daily cap and mappings
    And a disabled built-in evaluation with preconditions
    When the agent calls "org.online_evaluations"
    Then each row carries its id, project, evaluator id, state, level and execution mode
    And its evaluator type, engine kind, result type and version
    And its sampling rate, daily cap, end rule and schedule
    And its preconditions' fields and rules and its mappings' sources and field paths
    And when it was created and changed, and by whom

  @integration
  Scenario: org.online_evaluations never answers names, prompts, query text, values or keys
    Given an evaluation whose name, prompt, query, precondition value and provider key are known
    When the agent calls "org.online_evaluations"
    Then none of those texts appears anywhere in the answer
    And a metadata key or span name a customer chose answers as "other:" and a digest
    And a reserved metadata key such as "thread_id" answers as written

  @unit
  Scenario: A model outside the catalogue answers as a digest beside its provider
    Given a judge set to a catalogue model and another set to a custom deployment name
    Then the catalogue model answers as written with its provider
    And the custom deployment answers as "other:" and a digest with its provider

  @integration
  Scenario: A judge that names no model answers the project's judge default
    Given an LLM judge evaluation whose evaluator names no model
    And the project's judge default resolves to a catalogue model
    When the agent calls "org.online_evaluations"
    Then the row answers that model with source "project_default"
    And the default is read once per project on the page

  @integration
  Scenario: The judge model follows the settings-recovery switch as the run reads it
    Given an LLM judge whose saved evaluator keeps its model outside its settings
    And the monitor names another model in its own parameters
    When the agent calls "org.online_evaluations" with recovery on
    Then the row answers the saved evaluator's model
    When ops_evaluator_settings_recovery_disabled is on
    Then the row answers the monitor's own model, as the run would judge with

  @unit
  Scenario: What decides a match follows the editor flag as read now
    Then a trace evaluation with a query and match plan is matched by its query under the flag
    And by its preconditions without the flag or without a query
    And a batch or query-engine evaluation without the flag or a query matches nothing
    And a trace evaluation whose match plan is out of date matches nothing
    And a conversation evaluation is matched by its query only with a current conversation-end plan reading FROM conversations, else nothing

  @integration
  Scenario: org.online_evaluations reads the editor flag per project now
    Given ACME has two projects with a query evaluation each
    And release_online_evaluations_editor is off for one of them
    When the agent calls "org.online_evaluations"
    Then that project's row answers the flag off and matched by preconditions
    And the other project's row answers the flag on and matched by its query

  @integration
  Scenario: org.online_evaluations reads only the approved organization
    Given Globex has online evaluations too
    When the agent calls "org.online_evaluations" on ACME
    Then no Globex evaluation is answered
    When the agent names a Globex project
    Then the call is refused with "staff_function_not_found"

  @integration
  Scenario: org.online_evaluations narrows to one project and pages
    Given ACME holds three projects with an evaluation each
    When the agent names one project
    Then only that project's evaluations are answered
    When the agent asks a page of two
    Then the page reads on with a cursor to the third

  @integration
  Scenario: org.online_evaluations is reached only through a signed approval
    Given a redeemed "org:metadata" session on ACME that did not name "org.online_evaluations"
    When the agent calls "org.online_evaluations"
    Then the call is refused with "staff_function_not_approved"
    And a session approved for "ops:read" only is refused with "staff_function_scope_mismatch"

  @integration
  Scenario: Each org.online_evaluations call writes its trail row on Postgres
    Given a redeemed "org:metadata" session on ACME naming "org.online_evaluations" on Postgres
    When the agent calls "org.online_evaluations" for one project
    Then the trail row names the function, its input, the project and the rows answered
