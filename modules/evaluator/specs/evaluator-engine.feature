Feature: The engine an evaluator judges with
  As a LangWatch user
  I want every evaluator version to say how it judges: an LLM judge, a decision model, an
  agent, code, a query or a specialised check
  So that online evaluations run the engine of the version they resolve, and later engines
  can carry their own settings without changing what REST, the SDKs and MCP read

  The engine is a union on `kind`, stored beside the config on the evaluator and snapshotted
  on each version it appends (ADR-234). The legacy `evaluatorType` stays the public alias:
  each is derived from the other. A project records the engine on save while
  release_online_evaluations_editor is on; every reader derives it when none is stored.

  # --- Mapping ---

  @unit
  Scenario: Each legacy evaluator maps onto one engine
    Given evaluators saved before engines existed
    Then "langevals/llm_boolean", "langevals/llm_score" and "langevals/llm_category" map onto the LLM judge with a pass/fail, score or category result
    And an LLM judge whose model is a decision model maps onto the decision engine
    And "presidio/pii_detection" maps onto the PII engine
    And any other built-in check, such as "langevals/exact_match", maps onto the specialised engine naming it
    And a code evaluator maps onto inline code, and a workflow evaluator onto workflow code

  @unit
  Scenario: A built-in check that follows fixed rules reads as code, not a model
    Given a specialised engine naming "langevals/exact_match", "langevals/valid_format", "langevals/competitor_blocklist", "langevals/basic", "ragas/bleu_score", "ragas/rouge_score" or one of the "ragas/context_*" string checks
    Then it reads as running code
    And the PII engine and a specialised engine naming "lingua/language_detection" still read as a model
    And inline and workflow code read as code, and every judge, agent or query engine does not

  @unit
  Scenario: The legacy evaluator type is derived back from the engine
    Given an engine
    Then an LLM judge or decision engine reads as "langevals/llm_boolean", "langevals/llm_score" or "langevals/llm_category" by its result
    And a specialised engine reads as the check it names, and the PII engine as "presidio/pii_detection"
    And inline code reads as "code/<evaluator id>" and workflow code as "custom/<workflow id>"
    And a query engine reads as "langwatch/query", and an agent engine has no legacy type yet

  @unit
  Scenario: An unknown legacy evaluator type maps onto no engine
    Given an evaluator whose config names "langevals/retired_check", or no evaluator type
    When its engine is derived
    Then it maps onto no engine, naming the type it could not map

  @unit
  Scenario: A name every object inherits is no evaluator type
    Given an evaluator whose config names "constructor" or "toString"
    When its engine is derived
    Then it maps onto no engine, naming the type it could not map

  @unit
  Scenario: A judge saved with its model at the top level of its config reads that model
    Given an LLM judge saved with empty nested settings and a decision model at the top level
    When its engine is derived
    Then it maps onto the decision engine
    And a judge whose nested settings name a model reads the nested one

  @unit
  Scenario: A run records the judge engine its effective settings dispatch
    Given an LLM judge engine and the settings a run hands the judge
    Then a decision model in those settings records the decision engine
    And any other model records the LLM judge, whatever the version stored
    And an engine other than a judge is recorded as it is

  # --- Saving ---

  @unit
  Scenario: A save records the engine on the evaluator and on the version it appends
    Given a project with release_online_evaluations_editor on
    When a user creates an LLM judge "Polite" and later changes it to a decision model
    Then the evaluator records the decision engine
    And version 1 snapshots the LLM judge engine and version 2 the decision engine

  @unit
  Scenario: A save with the flag off records no engine
    Given a project with release_online_evaluations_editor off
    When a user creates an evaluator on "langevals/exact_match"
    Then the evaluator and version 1 record no engine
    And reading its engine still answers the specialised engine

  @unit
  Scenario: A flag that cannot be read records no engine and the save goes through
    Given a project whose flag read fails
    When a user creates an evaluator
    Then the evaluator is saved with no engine

  @unit
  Scenario: A save of an unknown legacy type records no engine
    Given a project with release_online_evaluations_editor on
    When a caller saves an evaluator whose config names a type the catalogue does not hold
    Then the evaluator is saved with no engine

  @unit
  Scenario: A move to an unknown legacy type clears the stored engine
    Given a project with release_online_evaluations_editor on
    And an LLM judge that records the LLM judge engine
    When a caller changes its config to a type the catalogue does not hold
    Then the evaluator and the version it appends record no engine

  # --- Reading ---

  @unit
  Scenario: A version without an engine reads the engine its legacy fields name
    Given an evaluator version written before engines were recorded
    When its engine is read
    Then it is the engine its evaluator type and settings map onto

  @unit
  Scenario: A stored engine the legacy fields no longer name is stale
    Given a version whose stored engine is the LLM judge
    And a previous release changed its model to a decision model without touching the engine
    When its engine is read
    Then it is the decision engine

  @unit
  Scenario: A stored engine this release cannot read is ignored
    Given a version whose stored engine has a kind this release does not know
    When the evaluator is read
    Then it reads with no stored engine and its engine is derived from its legacy fields

  @unit
  Scenario: An archived evaluator reads its engine from its stored row and runs no version
    Given an archived evaluator whose row records the specialised engine
    When a monitor that follows it is read to run an evaluation
    Then its evaluator reads with no version and the engine of its stored row

  @unit
  Scenario: REST and the version list publish no engine
    Given an evaluator that records an engine
    When it is read through the REST API or its versions are listed there
    Then the response carries the same fields as before engines existed

  @integration
  Scenario: The engine is stored on the evaluator and its version snapshot
    Given a Postgres-backed evaluator repository
    When an evaluator is created with the LLM judge engine and updated with the decision engine
    Then the evaluator reads back the decision engine
    And version 1 reads back the LLM judge engine and version 2 the decision engine

  @integration
  Scenario: A cleared engine is stored as none on the evaluator and its version snapshot
    Given a Postgres-backed evaluator repository
    When an evaluator created with the LLM judge engine is updated with its engine cleared
    Then the evaluator reads back no engine
    And version 1 reads back the LLM judge engine and version 2 no engine

  # --- PII (ADR-234 amendment, ADR-213) ---

  @unit
  Scenario: A stored specialised engine naming PII detection reads as the PII engine
    Given a version a previous release saved with the specialised engine naming "presidio/pii_detection"
    When its engine is read
    Then it is the PII engine

  @unit
  Scenario: A previous release reads a PII evaluator this release saved
    Given a PII evaluator this release saved, with the PII engine and "presidio/pii_detection" in its config
    When the previous release reads its engine
    Then the stored engine parses as none, without an error
    And the engine is derived from its config as the specialised engine naming "presidio/pii_detection"
    And it runs as "presidio/pii_detection", on the PII model

  # --- Failing answers (ADR-238) ---

  @unit
  Scenario: A judge saved with failing answers keeps them on its engine
    Given a project with release_online_evaluations_editor on
    When a user creates a category judge with the categories "solved" and "unsolved" and failOn "unsolved"
    Then the evaluator records the LLM judge engine with failOn "unsolved"
    And version 1 snapshots the same failOn

  @unit
  Scenario: A save that does not name the failing answers keeps those the judge can still give
    Given a category judge whose engine marks "unsolved" as failing
    When a user edits its prompt without sending failOn
    Then the version it appends still marks "unsolved" as failing
    And when the user removes the "unsolved" category, the next version marks no failing answer

  @unit
  Scenario: Sending no failing answers clears them
    Given a pass/fail judge whose engine marks "true" as failing
    When a user saves it with failOn cleared
    Then the evaluator records the LLM judge engine with no failOn

  @unit
  Scenario: failOn naming an answer the judge cannot give is refused
    Given a project with release_online_evaluations_editor on
    When a user saves a category judge with failOn "maybe" that its categories do not list
    Then the save is refused as a validation error on failOn naming the answers it can give
    And nothing is saved
    And a category judge listing no categories accepts the catalogue default's, which it answers with

  @unit
  Scenario: failOn on a judge with no answers or on another engine is refused
    Given a project with release_online_evaluations_editor on
    When a user saves a score judge or an exact match check with failOn
    Then the save is refused as a validation error on failOn

  @unit
  Scenario: failOn that marks every answer is refused
    Given a project with release_online_evaluations_editor on
    When a user saves a pass/fail judge with failOn "true" and "false"
    Then the save is refused, since the judge could never pass

  @unit
  Scenario: failOn is refused while the project records no engine
    Given a project with release_online_evaluations_editor off
    When a user saves a pass/fail judge with failOn "true"
    Then the save is refused, so the failing answers are never silently dropped
    And clearing the failing answers a judge already holds is refused the same way

  @unit
  Scenario: A stored judge engine keeps its failing answers when the legacy fields name its result
    Given a version whose stored engine is the LLM judge with failOn "unsolved"
    And a previous release moved its model to a decision model without touching the engine
    When its engine is read
    Then it is the decision engine with failOn "unsolved"
    And a stored engine whose result type no longer matches is read as the derived one
    And a sync that replaced its categories reads only the failing answers it can still give

  @unit
  Scenario: The editor proposes the answers a category prompt names
    Given a prompt that lists its answers as bullets, as "one of a, b or c" or in quotes
    When the editor asks for the proposed answers
    Then it gets those answers in order, without repeats
    And a prompt that names no answers proposes none

  @integration
  Scenario: The failing answers are stored on the evaluator and its version snapshot
    Given a Postgres-backed evaluator repository
    When an evaluator is created with the LLM judge engine marking "unsolved" as failing
    Then the evaluator and version 1 read back the same failOn

  # --- Copies (ADR-240) ---

  @unit
  Scenario: A copy carries the source's engine with its failing answers, questions and reasons
    Given a decision model judge marking "false" as failing, with a question and reasons
    When it is copied into another project with release_online_evaluations_editor on
    Then the copy and its version 1 record the same engine as the source

  @unit
  Scenario: A copy into a project that records no engine keeps what only the engine holds
    Given a decision model judge marking "false" as failing, with a question and reasons
    When it is copied into a project with release_online_evaluations_editor off
    Then the copy is not refused
    And the copy and its version 1 record the source's failing answers, questions and reasons
    And a copy of a judge whose engine holds nothing its config does not records no engine there

  @unit
  Scenario: Pushing to copies and syncing a copy carry the source's engine
    Given a judge and a copy of it in another project
    When the source's failing answers and questions change while its config stays the same
    And the source is pushed to its copies
    Then the copy records the new engine and appends a version snapshotting it
    And syncing the copy from a source that cleared them clears them on the copy

  @unit
  Scenario: A save that changes only the engine appends a version
    Given a project with release_online_evaluations_editor on
    And a pass/fail judge with no failing answers marked
    When a user saves it with failOn "true" and nothing else
    Then a version is appended that snapshots the new failOn, so runs on the latest version use it

  @integration
  Scenario: A copy written from its source stores the source's engine and a version of it
    Given a Postgres-backed evaluator repository
    When a copy's name and config are written unchanged with a new engine, then with none
    Then each write appends a version that reads back the engine it wrote

  @integration
  Scenario: Concurrent writes leave the evaluator and its latest version with the same engine
    Given a Postgres-backed evaluator repository and a copy recording no failing answers
    When two pushes write the same new engine at the same time
    Then exactly one version is appended for it
    And when two pushes write different engines at the same time
    Then the evaluator row holds the engine its latest version holds
