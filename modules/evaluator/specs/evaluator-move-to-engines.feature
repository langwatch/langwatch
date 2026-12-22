Feature: The upgrade moves langevals-run evaluators onto LangWatch engines
  As a LangWatch operator
  I want each evaluator that langevals runs today moved onto the engine LangWatch runs itself
  So that online evaluations stop depending on langevals without changing what they judge or bill

  The tenant step `evaluator:move-to-engines` walks one organization at a time. For each moved
  evaluator it appends one version authored by the system, with a history line, and records the
  engine on the row and the version whatever the editor flag says (ADR-234 rule 7 exception).
  The previous release keeps running every moved row: the legacy fields still name the type.

  # --- What moves ---

  @unit
  Scenario: An LLM judge moves to its stored engine with the same config
    Given a "langevals/llm_boolean", "langevals/llm_score" or "langevals/llm_category" evaluator with no stored engine
    When the move runs
    Then a new version authored by the system keeps the same config
    And it stores the LLM judge engine with the evaluator's result type
    And a judge on a decision model stores the decision engine instead
    And its history line says it moved to LangWatch's LLM judge

  @unit
  Scenario: PII detection moves to the specialised engine with the same entities
    Given a "presidio/pii_detection" evaluator
    When the move runs
    Then a new version keeps the same config and stores the specialised engine naming the type

  @unit
  Scenario: Language detection checking input against output becomes a decision model question
    Given a "lingua/language_detection" evaluator checking that the output matches the input language
    And the project runs Instant Evals on LangWatch Instant
    When the move runs
    Then the new version is a "langevals/llm_boolean" judge on "langwatch/instant-preview"
    And it asks "Is the output written in the same language as the input?"
    And it stores the decision engine with a pass/fail result

  @unit
  Scenario: Language detection expecting one language asks for that language by name
    Given a "lingua/language_detection" evaluator expecting the output in "FR"
    When the move runs
    Then the new version asks "Is the output written in French?"
    And every language code the catalogue offers has an English name

  @unit
  Scenario: Language detection uses the project's own decision model when it has one
    Given a project whose Instant Evals run on its own decision model
    When the move runs on its language detection evaluator
    Then the new version names that decision model

  @unit
  Scenario: A version the move writes for language detection runs on Instant Evals
    Given the version the move wrote for a language detection evaluator
    Then it parses with the evaluator schemas
    And its model is a decision model, which Instant Evals answers

  # --- What stays ---

  @unit
  Scenario: Language detection stays where Instant Evals do not run
    Given a project with no decision model, whose own decision model cannot run, or on an install where LangWatch Instant is not set up
    When the move runs on its language detection evaluator
    Then the evaluator is left with reason "instant_unavailable" and nothing is written
    And the organization ends migrated with no hold, the reason in its report
    And a later run moves it once Instant Evals run for the project

  @unit @integration
  Scenario: Self-hosted keeps language detection while its previous release cannot read the moved model id
    Given a self-hosted install whose upgrade ledger says it would roll back to a release older than 3.29.0, the first to read "langwatch/instant-preview"
    When the move runs on its language detection evaluator
    Then the evaluator is left with reason "previous_release_cannot_read" and nothing is written
    And the organization ends migrated with no hold, the reason in its report
    And an install whose previous release is 3.29.0 or later moves it
    And the release being installed is never the rollback target
    And when the ledger records no release below it, or cannot be read, the oldest supported release decides
    And the whole ledger is read, and one too long to read to its end counts as unreadable
    And a later run moves it once the install upgraded past a release that reads the id
    And Cloud, whose previous release reads the id, moves it

  @unit
  Scenario: PII detection stays where the install cannot run the PII model
    Given an install without the Enterprise licence the PII model needs, or with no PII model set up
    When the move runs on its PII detection evaluator
    Then the evaluator is left with reason "pii_model_unavailable" and nothing is written
    And the organization ends migrated with no hold, the reason in its report, or held pending when the access cannot be read
    And a later run moves it once the licence or the model is there

  @unit
  Scenario: Evaluators without an exact LangWatch engine are left with a reason
    Given evaluators of other langevals types
    When the move runs
    Then "ragas/*" checks are left with "ragas_port_pending"
    And "azure/*" checks and "openai/moderation" are left with "billing_would_change"
    And "langevals/exact_match", "langevals/basic", "langevals/valid_format", "ragas/bleu_score" and "ragas/rouge_score" are left with "no_exact_engine"
    And any other langevals type is left with "no_move_defined"
    And code, workflow, native and query evaluators are not reported

  # --- Labels ---

  @unit @integration
  Scenario: Labels on the latest version follow the moved version
    Given an evaluator with a label on its latest version and another on an older version
    When the move runs
    Then the label on the latest version points at the new version
    And the label on the older version stays where it was, and the report names it

  # --- Running it ---

  @unit @integration
  Scenario: A second move changes nothing
    Given the move already ran
    When it runs again
    Then every moved evaluator reads as already moved and no version is written
    And each reports its current type, engine and version

  @unit
  Scenario: A dry run writes nothing
    When the move runs as a dry run
    Then it reports what it would move, with no new version number
    And no version, label or engine is written

  @unit @integration
  Scenario: A write that finds the evaluator changed reads it again
    Given someone saves the evaluator after the move read it
    When the move writes
    Then the write is refused as stale and the move reads the evaluator again before writing
    And of two passes that prepared the same move, only the first writes a version and moves labels

  # --- The tenant step ---

  @unit
  Scenario: Cloud holds a project until its editor flag is on
    Given the hosted product
    And a project whose release_online_evaluations_editor is off or cannot be read
    When the step runs for its organization
    Then nothing is written in that project
    And with the flag off the organization is held waiting on a person, the report naming the project as "editor_flag_off"
    And with the flag unreadable it is held as pending, retried on its own, the report naming it "editor_flag_unreadable"

  @unit
  Scenario: Self-hosted moves every project whatever the flag says
    Given a self-hosted install with release_online_evaluations_editor off
    When the step runs for an organization
    Then every project's evaluators are moved and the organization is finalized

  # Automatic waits settle the organization; only a Cloud flag left off waits on a person (ADR-271).
  @unit
  Scenario: An evaluator waiting on the install never holds the organization for a person
    Given an organization whose only evaluators left wait on a licence, a model or a release
    When the step runs for it
    Then the organization ends migrated with no hold, each evaluator's reason in its report
    And on Cloud, a project whose editor flag is off still holds it for a person
