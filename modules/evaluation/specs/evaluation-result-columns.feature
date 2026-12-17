Feature: An online evaluation run records its result columns

  Each run records, beside its verdict, why it ran (Origin: online, backfill, audit or evaluate,
  a plain call to the evaluate route that is never an online run), the kind
  of evaluator that judged it (Engine: llm_judge, decision, agent, code, query or specialised),
  what the judge read (JudgedOn: text, audio or image), the reason code on a fail (Reason), the
  conversation the trace belongs to (ConversationId) and what it cost in US dollars (CostUsd).
  An LLM judge run also records the input tokens its judge call sent (JudgeInputTokens, cached
  ones included) and how many of them the prompt cache served (JudgeCacheReadTokens), ADR-249.
  A project records them while release_online_evaluations_foundations is on. They are stored on
  evaluation_runs. Every column but the two judge token counts is queryable on the LangWatchQL
  evaluations view. Trace views leave out audit runs. A run that did not record a column reads it
  as null.

  @unit
  Scenario: A judged online run records its origin, engine, what it read, conversation and cost
    Given a project with release_online_evaluations_foundations on
    And a monitor on the LLM judge "langevals/llm_boolean"
    And a trace in the conversation "thread-1"
    When an evaluation runs and the judge charges 0.002 USD
    Then the reported result records origin "online", engine "llm_judge" and judged on "text"
    And it records conversation "thread-1" and a cost of 0.002 US dollars

  @unit
  Scenario: An LLM judge run records its input tokens and the ones the prompt cache served
    Given a project with release_online_evaluations_foundations on
    And a monitor on the LLM judge "langevals/llm_boolean"
    When the judge sends 300 uncached input tokens, reads 1700 from the prompt cache and writes 100 to it
    Then the reported result records 2100 judge input tokens and 1700 judge cache read tokens

  @unit
  Scenario: A run whose judge reported no token usage records no judge token columns
    Given a project with release_online_evaluations_foundations on
    When a run is judged by an evaluator that reports no token usage, or never reaches its judge
    Then the reported result records nothing for judge input tokens and judge cache read tokens

  @unit
  Scenario: Each evaluator type records its engine
    Given an evaluator type
    Then an LLM judge records "llm_judge", a code evaluator "code" and a built-in check "specialised"
    And a workflow or an SDK-reported evaluator records no engine
    And when the resolved evaluator version has an engine, that engine is recorded: an LLM judge on a decision model records "decision", and workflow code records none

  @unit
  Scenario: A cost in another currency records no US dollar cost
    Given a judge that charges 0.002 EUR
    When the run's result columns are recorded
    Then the run records no US dollar cost

  @unit
  Scenario: A run that never reached its evaluator records no judged on
    Given a project with release_online_evaluations_foundations on
    When a run is skipped, or the evaluator call fails
    Then the reported result records origin "online" and the engine
    And it records nothing for judged on and cost

  @unit
  Scenario: An evaluator that answers skipped records a skipped run with its result columns
    Given a project with release_online_evaluations_foundations on
    And a monitor on the built-in check "lingua/language_detection"
    When the evaluator answers skipped because the text is too short
    Then a reported result with status "skipped" is emitted with the evaluator's details
    And it records origin "online" and engine "specialised"
    And it records nothing for judged on and cost

  @unit
  Scenario: A trace the pipeline cannot evaluate records no run
    Given a trace that has no thread_id and a thread-based monitor
    When the pipeline scores the trace
    Then the skip is marked as not evaluatable and the evaluator is not called
    And no evaluation result event is emitted

  @unit
  Scenario: A project with only the editor flag records the result columns
    Given a project with release_online_evaluations_foundations off and release_online_evaluations_editor on
    When an evaluation runs and the judge charges 0.002 USD
    Then the reported result records its origin and a cost of 0.002 USD

  @unit
  Scenario: A project with the flag off records no result columns
    Given a project with release_online_evaluations_foundations off
    When an evaluation runs
    Then the reported result carries none of the result columns

  @unit
  Scenario: A flag that cannot be read records no result columns and the run still reports
    Given the feature flag read fails for the project
    When an evaluation runs
    Then the run reports its verdict
    And it carries none of the result columns

  @unit
  Scenario: The run fold keeps the result columns of the terminal event
    Given a reported or completed evaluation event carrying result columns
    When the run is folded
    Then the run state holds each result column
    And an event written before the columns existed folds them as null

  @integration
  Scenario: The result columns are stored on the run and read back
    Given a reported evaluation event with every result column set
    When the run is folded and written to ClickHouse
    Then the stored run reads back with each result column
    And a run reported without them reads back with each as null

  @integration
  Scenario: Trace views leave out audit runs
    Given a trace with an online run, an audit run and a run with no origin
    When the trace list reads the trace's evaluation summaries
    Then it shows the online run and the run with no origin
    And it does not show the audit run

  @unit
  Scenario: The LangWatchQL evaluations view exposes the result columns
    Given the LangWatchQL evaluations view
    Then it exposes Origin, Engine, JudgedOn, Reason, ConversationId and CostUsd
    And Reason needs output content access and CostUsd needs cost:view, as on every other view

  @unit
  Scenario: A report that names the evaluate origin carries it to its run
    Given a report command for a plain evaluate call with origin "evaluate"
    When the command is handled and the run is folded
    Then the reported event and the run record origin "evaluate"

  @unit
  Scenario: A report with an origin this release does not know is refused
    Given a report command with origin "replay"
    When the command is validated
    Then it is refused instead of storing a run without its origin

  @integration
  Scenario: An evaluate run is stored and read back with its origin
    Given a reported evaluation event with origin "evaluate"
    When the run is folded and written to ClickHouse
    Then the stored run reads back with origin "evaluate"

  @integration
  Scenario: Trace views show a plain evaluate call's run
    Given a trace with a run whose origin is "evaluate"
    When the trace list reads the trace's evaluation summaries
    Then it shows the run
