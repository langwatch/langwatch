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
  Scenario: A language detection evaluator becomes the right language question
    Given a "lingua/language_detection" evaluator
    When the move runs
    Then a new version is a yes or no question on a decision model, failing on true
    And with no expected language it is saved as a new evaluator of the "Replies in the right language" template is
    And with an expected language the question asks for that language
    And its history line says it moved to a decision model question, or to the LLM judge where that is what it became
    And a second move changes nothing

  @unit
  Scenario: A moved language check names a model the install can run
    When the move runs on a language detection evaluator
    Then with an own decision model set for Instant Evals it names that model
    And otherwise on the hosted product it is an LLM judge on the project's own models, never LangWatch Instant
    And on a self-hosted install it names the project's first own decision model
    And with no decision model of its own it is an LLM judge on the project's normal model, asking the same question and failing on true

  @unit
  Scenario: A moved check keeps the model it was saved with
    Given a self-hosted install whose project has no decision model of its own
    And a retired evaluator saved with a model the project can call
    When the move runs
    Then the judge names the saved model, whether or not the project has a normal model that runs
    And a saved model the project cannot call gives way to the project's normal model
    And so does one its vendor ends within 30 days, unless the normal model that runs ends no later
    And a check whose online evaluations are saved with different models moves to the normal model

  @unit
  Scenario: On the hosted product a moved check keeps the model that answers it
    Given a Cloud project without a ready decision model of its own
    When the move runs on an evaluator of any retired id
    Then one saved with a model the project can call names that model, also when its vendor ends it soon
    And one that runs on the project's normal model is saved without a model, so it follows that setting
    And one whose online evaluations are saved with different models is left with reason "monitor_settings_differ"
    And one with no model of either kind is left with reason "judge_model_unavailable"

  @unit
  Scenario: A language check waits for a model where the project has none
    Given a self-hosted install whose project has no decision model and no normal model
    When the move runs on its language detection evaluator
    Then the evaluator is left with reason "judge_model_unavailable" and nothing is written
    And the organization ends migrated with no hold, the reason in its report
    And a later run moves it once the project has a model

  @unit
  Scenario: A language check waits while the project's normal model cannot run
    Given a self-hosted install whose project has no decision model
    And a normal model whose provider is switched off
    When the move runs on its language detection evaluator
    Then the evaluator is left with reason "judge_model_unavailable" and nothing is written
    And no model of another provider is saved for it, although a call by the old id may run on one
    And a later run moves it once the provider is on

  @unit
  Scenario: A language check keeps the settings its runs read
    Given language detection evaluators with their settings at the top level of the config
    And others with no settings of their own, whose online evaluations name the language
    When the move runs
    Then the first ask for the language at the top level
    And the others are left with reason "settings_on_monitor" until a pass that reads the online evaluations
    And that pass asks for the language they name
    And where they name different languages the evaluator is left with reason "monitor_settings_differ"

  @unit
  Scenario: Language checks move in an organization that finished the engine move before
    Given an organization that finished `evaluator:move-to-engines` on an earlier release
    When the step `monitor:move-retired-evaluators` runs
    Then each language detection evaluator is moved, and its online evaluations name the judge
    And no other evaluator and no query is written
    And an online evaluation that was off stays off, its evaluator moved too
    And on Cloud a project whose editor flag is off is held
    And a second pass writes nothing

  @unit
  Scenario: The checks of a retired service become a question on a decision model
    Given evaluators of the ids ADR-288 retires
    When the move runs
    Then each gets one new version that asks what its settings said, on the engine its answers need
    And an off topic check becomes a category question with its topics and "other"
    And two online evaluations that set different topics on one evaluator leave it with reason "monitor_settings_differ"

  @unit
  Scenario: A check that never judged is not switched on by the move
    Given an "azure/" evaluator in a project with no Azure Safety keys
    And an "openai/moderation" evaluator on the hosted product, or on an install with no OpenAI key
    When the move runs
    Then the evaluator is left with reason "never_judged" and nothing is written
    And its online evaluations are switched off
    And one pinned to an older version that judges stays on
    And with the keys there it moves like the others, and its online evaluations stay as they were
    And the organization is finalized

  @unit
  Scenario: A guardrail on a check that never judged stays on after the move
    Given a guardrail and an online evaluation on one check that never judged
    When the move runs, once or again
    Then the guardrail is as it was, and only the online evaluation is switched off
    And the organization is finalized

  @unit
  Scenario: The later retired checks move in an organization that finished the earlier step
    Given an organization that finished "monitor:move-retired-evaluators" on an earlier release
    When the step "monitor:move-dropped-evaluators" runs
    Then its evaluators of the ids retired since are moved, and their online evaluations name the judge

  # --- What stays ---

  @unit
  Scenario: PII detection stays where the install cannot run the PII model
    Given an install without the Enterprise licence the PII model needs, or with no PII model set up
    When the move runs on its PII detection evaluator
    Then the evaluator is left with reason "pii_model_unavailable" and nothing is written
    And the organization ends migrated with no hold, the reason in its report
    And when the access cannot be read, the evaluator is left with reason "pii_access_unreadable" and the organization is held pending
    And a later run moves it once the licence or the model is there

  @unit
  Scenario: Evaluators without an exact LangWatch engine are left with a reason
    Given evaluators of other langevals types
    When the move runs
    Then "langevals/exact_match", "langevals/basic" and "langevals/valid_format" are left with "no_exact_engine"
    And any other langevals type is left with "no_move_defined"
    And RAGAS checks, which run on LangWatch under their own ids, are not reported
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
  Scenario: The evaluator module declares the move as an organization tenant step
    When the worker collects the installed migration steps
    Then evaluator:move-to-engines is a background tenant step on the organization axis
    And it runs automatically for every organization, on self-hosted and on Cloud
    And it waits until no process of an older release is running

  @unit
  Scenario: Cloud holds a project until its editor flag is on
    Given the hosted product
    And a project whose release_online_evaluations_editor is off or cannot be read
    When the step runs for its organization
    Then nothing is written in that project
    And with the flag off the organization is held waiting on a person, the report naming the project as "editor_flag_off"
    And with the flag unreadable it is held as pending, retried on its own, the report naming it "editor_flag_unreadable"

  @unit
  Scenario: An organization without a project says so in the evaluator step's report
    Given LangWatch Cloud
    And an organization with no project yet
    When the step runs for it
    Then the step finishes, and its report counts no project
    And once it has a project with the editor flag off, the next run holds it for a person and counts that project

  @unit
  Scenario: Self-hosted moves every project whatever the flag says
    Given a self-hosted install with release_online_evaluations_editor off
    When the step runs for an organization
    Then every project's evaluators are moved and the organization is finalized

  @unit
  Scenario: An archived project does not stop the move of its organization
    Given an organization with a live project and an archived one, each with an evaluator to move
    When the step runs for the organization
    Then the evaluator of the live project is moved
    And the archived project is neither read nor written, nor named in the report
    And the organization is finalized

  # Automatic waits settle the organization; only a Cloud flag left off waits on a person (ADR-274).
  @unit
  Scenario: An evaluator waiting on the install never holds the organization for a person
    Given an organization whose only evaluators left wait on a licence or a model
    When the step runs for it
    Then the organization ends migrated with no hold, each evaluator's reason in its report
    And on Cloud, a project whose editor flag is off still holds it for a person
