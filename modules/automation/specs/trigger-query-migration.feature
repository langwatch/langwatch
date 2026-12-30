Feature: Old trigger conditions move onto statements only where they prove equal
  Trace automations saved before statements existed hold a filter query or a legacy filters
  document. A background step and every save under the trigger query flag translate that condition
  into a rows statement over traces, and adopt it only when its plan runs fully in memory and the
  filter the plan derives parses to the same tree as the original. Everything else keeps its old
  path with a recorded reason, listed in the step report on the Ops Upgrades page. The old columns
  are never cleared. ADR-258 (dev/docs/adr/258-silent-migration-of-trigger-conditions.md).

  @unit
  Scenario: A filter query that proves equal is adopted with its statement and plan
    Given a trace automation whose filter query is "cost:>0.5"
    When the migration decides it
    Then the automation holds the statement "SELECT TraceId FROM traces WHERE TotalCost > 0.5"
    And its plan matches rows in memory with the trace filter "cost:>0.5"
    And the decision is recorded as adopted with the condition it was made on
    And its filter query is kept as it was

  @unit
  Scenario: A legacy filters document that proves equal is adopted
    Given a trace automation whose filters document names the topic "billing"
    When the migration decides it
    Then the automation holds a statement translated from the filter 'topic:"billing"'
    And the decision is recorded as adopted

  @unit
  Scenario: A filter that reads spans stays on the old path
    Given a trace automation whose filter query reads a span field
    When the migration decides it
    Then it holds no statement
    And the decision is recorded as not adopted with the reason "span_fields"

  @unit
  Scenario: A filter with a field the trace view cannot answer stays on the old path
    Given a trace automation whose filter query names a field the trace view has no column for
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "unsupported_field" and that field

  @unit
  Scenario: A filter the statement compiler refuses stays on the old path
    Given a trace automation whose filter query the statement compiler refuses
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "refused_filter"

  @unit
  Scenario: A trigger holding both a filter query and a filters document stays on the old path
    Given a trace automation with a filter query and a filters document both set
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "both_conditions"

  @unit
  Scenario: A legacy field with no equal filter-language reading stays on the old path
    Given a trace automation whose filters document names a field with no equal reading
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "legacy_field" and that field

  @unit
  Scenario: A statement analytics refuses stays on the old path
    Given a trace automation whose translated statement analytics refuses
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "statement_refused"

  @unit
  Scenario: A statement whose plan needs ClickHouse stays on the old path
    Given a trace automation whose translated statement needs ClickHouse to match
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "needs_clickhouse"

  @unit
  Scenario: A statement whose derived filter is a different tree stays on the old path
    Given a trace automation whose translated plan derives a filter that parses to another tree
    When the migration decides it
    Then the decision is recorded as not adopted with the reason "no_round_trip"

  @unit
  Scenario: A graph alert keeps its series
    Given a graph alert
    When the migration decides it
    Then it holds no statement
    And the decision is recorded as not adopted with the reason "graph_alert"

  @unit
  Scenario: A statement an author wrote is never touched by the migration
    Given a trace automation whose statement an author wrote
    When the migration step runs
    Then the automation is left exactly as it was

  @unit
  Scenario: The step report lists the automations kept on their old path with the reason
    Given one automation that proves equal and one that reads spans
    When the migration step runs
    Then the report counts one adopted and one not adopted under "span_fields"
    And it lists the second automation's project, id and reason

  @unit
  Scenario: Running the migration step twice changes nothing the second time
    Given the migration step has run over a project's automations
    When it runs again
    Then every automation is counted as settled and none is written

  @unit
  Scenario: A dry run of the migration step writes nothing
    Given a trace automation whose filter query proves equal
    When the migration step runs as a dry run
    Then the automation holds no statement and no decision
    And no checkpoint is saved

  @unit
  Scenario: The migration step resumes after its checkpoint
    Given the migration step saved a checkpoint after a full page of automations
    When it runs again from that checkpoint
    Then it decides only the automations after the checkpoint

  @unit
  Scenario: An automation edited while the step decides it is left alone
    Given a trace automation whose filter changes between the step reading and writing it
    When the step writes its decision
    Then nothing is written and the report counts it as changed

  @unit
  Scenario: A migrated statement whose filter changed since runs on the old path
    Given a trace automation adopted on the filter query "cost:>0.5"
    And an older release then changed its filter query without touching the statement
    When the automation's match path is chosen
    Then it matches on its old path

  @unit
  Scenario: The migration step is a background data step that waits for older images
    Given the automation module is installed on a worker
    Then it declares the step "automation:triggers-to-queries" as a background data step
    And the step waits until no older image serves and runs after the JSON-text step

  @integration
  Scenario: The Postgres repository pages undecided automations and writes a decision only while it holds
    Given automations of two projects, one deleted, one a report and one with an authored statement
    When the repository pages them for the migration
    Then it returns the live, non-report automations without an authored statement, by id
    And a decision written while the condition holds lands without moving updatedAt
    And a decision written after the filter changed lands nowhere

  @unit
  Scenario: Saving a filter under the flag also stores the statement it proves equal to
    Given the trigger query flag is on for the project
    When a trace automation is created through the public API with the filter query "cost:>0.5"
    Then it stores that filter query, the proven statement, its plan and an adopted decision

  @unit
  Scenario: Saving a filter under the flag that does not prove equal keeps the old path
    Given the trigger query flag is on for the project
    When a trace automation is created through the public API with a filter that reads spans
    Then it stores the filter query with no statement and a decision not adopted for "span_fields"

  @unit
  Scenario: Saving a filter with the flag off keeps today's columns
    Given the trigger query flag is off for the project
    When a trace automation is created through the public API with the filter query "cost:>0.5"
    Then it stores the filter query with no statement and no decision

  @unit
  Scenario: Changing the filter of a migrated automation derives its statement again
    Given the trigger query flag is on and a trace automation adopted on "cost:>0.5"
    When its filter query is changed through the public API to "cost:>1"
    Then it stores the statement proven equal to "cost:>1" and a new decision

  @unit
  Scenario: Changing the filter of a migrated automation with the flag off clears its statement
    Given the trigger query flag is off and a trace automation adopted on "cost:>0.5"
    When its filter query is changed through the public API to "cost:>1"
    Then it holds no statement, no plan and no decision
