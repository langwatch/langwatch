Feature: The editor opens an online evaluation the upgrade moved onto a query
  As a LangWatch user whose online evaluations were moved by the upgrade
  I want the editor to show, test and save what each one really reads
  So that opening one and saving it changes nothing about how it judges

  The move gives an evaluation a query that selects no variables, `SELECT TraceId FROM traces` or
  its conversations twin, and leaves its mappings alone (ADR-274). While the query selects no
  variable, a run builds the judge's input from those mappings, or from the evaluator's defaults
  when it stored none. The editor reads the same mappings through the same function.

  # The kinds: a trace-level and a conversation-level LLM judge, PII detection, a yes/no, a score
  # and a category judge, a code evaluator, and a workflow evaluator.

  @integration
  Scenario: How to judge names what a moved evaluation reads
    Given a moved evaluation of each kind
    When the member opens it in the editor
    Then How to judge names each field the judge reads and where on the trace or conversation it comes from
    And for a code evaluator it names only the inputs the code declares
    And it says a variable added in What to evaluate replaces them
    And it does not say that nothing reaches the judge

  @integration
  Scenario: A variable added to a moved evaluation replaces its mappings
    Given a moved evaluation that maps input and output
    When the member's query selects a variable
    Then How to judge no longer names the mapped fields, and the variable's row says "Not in the prompt"
    And Test it sends no mappings that would replace it with the mapped fields

  @integration
  Scenario: A saved query without variables reads the mappings whoever wrote it
    Given a moved evaluation with no mapping stored, whose query a member gave a filter and saved
    When the member opens it again
    Then How to judge names the evaluator's default fields

  @integration
  Scenario: An evaluation that reads nothing still says so
    Given a new evaluation, a saved one whose stored query selects variables, or a code evaluator with an empty mapping
    When its drafted query selects no variable
    Then How to judge says nothing reaches the judge yet
    And Save writes nothing and Test it stays blocked
    And Test it lists no trace and says nothing failed to load

  @integration
  Scenario: Test it lists and judges what a moved evaluation reads
    Given a moved evaluation of each kind
    When the member opens it and runs the test
    Then the preview and the test name the evaluation's own mappings
    And the preview names the judge's model and token limit, so a long trace is cut as the run cuts it
    And the listed rows and verdicts show

  @integration
  Scenario: Backtest reads a moved evaluation's own inputs
    Given a moved LLM judge whose prompt names input, and a moved PII detection
    When the member opens Backtest
    Then a run on past traces sends the evaluation's own mappings
    And on a dataset each field the evaluation reads takes a column
    And a field the judge's prompt does not name may be left out, as may PII detection's until none is left
    And the run sends the columns picked

  @integration
  Scenario: Test it and the estimate apply the kept conditions
    Given a moved evaluation with a condition kept from its earlier setup
    When the member opens it
    Then the listed traces, each test, a backtest on past traces and the estimate all send that condition
    And a condition still being written, or a batch evaluation, sends none

  @unit @integration
  Scenario: Conditions no run can read show under Only when and judge nothing
    Given an evaluation whose stored conditions are not a list, as an older version left them
    When the member opens it
    Then "Only when" says the condition cannot be read, and offers to remove it
    And the listed traces, each test, a backtest and the estimate send a condition no trace meets
    And saving writes the stored value back unchanged
    When they remove it
    Then "Only when" is gone and nothing is sent for it

  @unit @integration
  Scenario: Test it says how many matches its conditions were checked on when it lists too few
    Given the conditions were checked on the first 200 matches and more matched
    When none of them meets the conditions
    Then Test it and the backtest say "0 of the first 200 match" in place of an empty result
    And with 3 that do, the line above the list says "3 of the first 200 match"

  @integration
  Scenario: Saving a moved evaluation unchanged writes back what the judge reads
    Given a moved evaluation of each kind, with mappings stored and with none
    When the member opens it and saves without a change
    Then the save names the same mappings, null when none were stored, and the same query, level and conditions
    And no evaluator version is written

  @integration
  Scenario: A moved evaluation of a conversation saves with another model
    Given a moved evaluation of one trace whose prompt reads the conversation, which its mapping takes from the thread
    When the member picks another model and saves
    Then it saves with that model, and with the same prompt, mappings and query
    And a run after it is sent the same conversation as before
    But a prompt that reads a field neither the query nor the mapping fills is refused

  @unit
  Scenario: An unchanged save leaves the judge's input as it was
    Given a moved evaluation of each kind, with mappings stored and with none
    When the editor's unchanged save is written
    Then a run of the evaluation hands the judge the same data as before the save

  @unit
  Scenario: Null mappings stay null when an evaluation is written
    Given an evaluation that stores no mappings
    When it is updated with null mappings, patched without naming them, or copied to another project
    Then it still stores no mappings, as an SQL null
    And an update with an empty mapping stores the empty mapping
