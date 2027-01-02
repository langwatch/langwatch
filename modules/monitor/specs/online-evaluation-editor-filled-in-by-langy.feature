Feature: Langy fills in the online evaluation editor
  With the editor open, a member asks Langy in the panel for a check, such as "check that angry
  customers get an apology". Langy writes the name, the query, the judge and the rest into the
  open form. Every field it wrote is lit, with Keep and Undo. Langy can list the traces that
  match and test the check on them after the member says yes to the price. The member presses
  Save. ADR-290.

  Background:
    Given a project with release_online_evaluations_editor and release_langy_ui_actions on

  # ─── What Langy reads ───────────────────────────────────────────────────

  @integration
  Scenario: Langy reads the open draft under the API's field names
    Given a new evaluation is open with a name typed
    When Langy reads the editor
    Then the answer has the name, the level, the query, the judge and the revision
    And it lists what still stops a save

  # ─── What Langy writes ──────────────────────────────────────────────────

  @unit
  Scenario: Several fields are written at once
    When Langy writes a name, a level, a query and a judge
    Then the draft holds all four
    And each is marked as written by Langy

  @unit
  Scenario: A judge setting Langy leaves out stays as it is
    Given a judge with a model and failing answers picked
    When Langy writes only its prompt
    Then the model and the failing answers are unchanged

  @unit
  Scenario: A new query and the prompt that reads its variables land together
    When Langy writes a query with a new variable and a prompt that reads it
    Then the prompt is as Langy wrote it

  @unit
  Scenario: A field the level does not read is refused
    When Langy writes an end rule for a trace level evaluation
    Then nothing is written
    And the refusal names the end rule

  @unit
  Scenario: A judge the editor cannot show is refused
    When Langy writes a workflow evaluator as the judge
    Then nothing is written
    And the refusal says why

  @unit
  Scenario: A judge setting the form does not hold is refused by name
    When Langy writes a prompt outside the judge's settings, or a setting the form has no place for
    Then nothing is written
    And the refusal names what it sent

  @unit
  Scenario: A judge sent back as Langy read it is taken
    Given the state answers a judge with parts the form does not show, such as a token limit
    When Langy sends that judge back with a new prompt and the rest unchanged
    Then the prompt is written
    And a part the form does not show is refused only when its value differs

  @unit
  Scenario: Langy changes one setting of an exact check
    Given the judge is Exact match, which ignores case, outer spaces and punctuation
    When Langy writes that case counts
    Then Exact match still ignores outer spaces and punctuation
    And a setting Exact match does not have is refused by name

  @unit
  Scenario: Langy writes text rules in place of the judge
    Given the judge is an LLM judge
    When Langy writes text rules
    Then the judge is Text rules with the rules it wrote

  @integration
  Scenario: A query the server refuses is not written
    When Langy writes a query that names a column that does not exist
    Then the form is unchanged
    And Langy reads the reasons

  @integration
  Scenario: Langy writes nothing behind a save
    Given the member pressed Save and is asked something, or the save is running
    When Langy writes a name
    Then nothing is written
    And Langy is told to wait

  @integration
  Scenario: Langy never saves
    When Langy fills in the whole form
    Then nothing is saved until the member presses Save

  # ─── The member's own typing ────────────────────────────────────────────

  @unit
  Scenario: A field the member changed since Langy read it is not overwritten
    Given Langy read the editor
    And the member then changed the prompt
    When Langy writes a prompt and a name from what it read
    Then nothing is written
    And the answer names the prompt

  @unit
  Scenario: A field the member changed does not hold back the others
    Given Langy read the editor
    And the member then changed the name
    When Langy writes a prompt from what it read
    Then the prompt is written
    And the name is the member's

  @integration
  Scenario: What Langy read before the page was opened again counts for nothing
    Given Langy read the editor and the page was opened again
    When Langy writes a name from what it read
    Then nothing is written

  @integration
  Scenario: Typing while the server checks Langy's query is kept
    Given Langy's query is being checked by the server
    When the member types in the query
    Then the query is the member's
    And Langy is told the query changed

  # ─── Keep and Undo ──────────────────────────────────────────────────────

  @unit
  Scenario: Undo brings back what was there before Langy
    Given Langy wrote the query and the judge
    When the member undoes both
    Then the query and the judge are as they were

  @unit
  Scenario: Undo leaves a field the member changed after Langy
    Given Langy wrote the prompt and the model
    And the member then changed the prompt
    When the member undoes how to judge
    Then the model is as it was before Langy
    And the prompt is the member's

  @unit
  Scenario: Two writes by Langy are undone together
    Given Langy wrote a prompt and then another one
    When the member undoes how to judge
    Then the prompt is the one from before the first

  @unit
  Scenario: Keep ends the light and changes nothing
    Given Langy wrote the name
    When the member keeps it
    Then the name is Langy's and is no longer marked

  @unit
  Scenario: A correction the page makes does not end Langy's change
    Given Langy wrote a prompt that reads a variable
    When the variable is renamed in the query
    Then the prompt is still marked as written by Langy

  @integration
  Scenario: What Langy wrote is lit with Keep and Undo
    When Langy writes a name, a query and a prompt
    Then the name, what to evaluate and how to judge each show Keep and Undo
    And typing in the name takes its Keep and Undo away

  @integration
  Scenario: The kinds of judge stay in view while Langy's change is marked
    When Langy changes how to judge
    Then the row of kinds of judge is still drawn
    And it is still drawn after Keep and after Undo

  @integration
  Scenario: Every box shows what Langy wrote, and after Undo what was there before
    Given the judge gives a score from 1 to 5
    When Langy writes a range from 0 to 10
    Then the boxes of the range show 0 and 10
    And after Undo they show 1 and 5

  @unit
  Scenario: Undo leaves the examples of the judge as they are now
    Given Langy wrote the prompt of a judge with examples
    And a save then dropped one of them
    When the member undoes how to judge
    Then the prompt is as it was before Langy
    And the dropped example stays out

  @integration
  Scenario: The examples follow the version Langy picks
    Given the version under a deploy label holds an example the latest one lacks
    When Langy picks that label
    Then How to judge lists the example
    And after Undo it lists none

  @integration
  Scenario: A query the words cannot say opens the Query tab, and Undo goes back to Simple
    Given What to evaluate shows Simple
    When Langy in the panel writes a condition the sentence cannot say
    Then the Query tab opens with its line lit
    And the member can still go back to Simple
    And Undo brings back the query from before and Simple

  @integration
  Scenario: Edit with Langy and Langy in the panel share one Undo
    Given Edit with Langy changed the query
    When Langy in the panel changes it again
    And the member presses Undo
    Then the query is the one from before both

  # ─── Matching traces and the test ───────────────────────────────────────

  @integration
  Scenario: Langy reads the traces that match
    When Langy asks for the matching traces
    Then the answer lists the traces under Test it with what the judge would read

  @unit
  Scenario: A test asks the member first, with its price
    When Langy asks to test the draft
    Then the member is asked "Test online evaluation" with the number of traces and the price
    And no judge has run

  @unit
  Scenario: A yes runs that test
    Given the member said yes to the test of this draft
    When Langy asks again
    Then the test starts and Langy is told it started

  @unit
  Scenario: A key without a conversation cannot start a test
    When a key that no Langy conversation holds asks to test the draft
    Then it is refused and no judge has run

  @integration
  Scenario: A yes to an earlier draft does not run a later one
    Given the member said yes to a test
    And the draft changed before it started
    When the test is asked to start
    Then no judge runs
    And Langy is told the draft changed

  @unit
  Scenario: A test that cannot run asks nothing
    Given the judge has no prompt
    When Langy asks to test the draft
    Then the member is asked nothing
    And Langy reads what is missing

  @integration
  Scenario: Langy reads the verdicts
    Given a test finished on the listed traces
    When Langy reads the editor
    Then the answer has each trace's verdict

  @integration
  Scenario: Langy reads the test it just started
    Given Langy is told that the test it quoted started
    When it reads the editor at once
    Then the answer is about that test, never that none was run

  # ─── Where it is offered ────────────────────────────────────────────────

  @unit
  Scenario: Langy knows it can fill in a new evaluation
    Given the page for a new evaluation is open
    When the member sends Langy a message
    Then the turn tells Langy the editor answers its actions

  @unit
  Scenario: Without the editor open Langy gets a link to it
    Given no page is open
    When Langy writes a name
    Then the answer is a link to a new online evaluation
    And nothing is written

  @unit
  Scenario: The actions are absent while the editor is not released
    Given release_online_evaluations_editor is off
    When the actions are listed or one is sent
    Then the editor's actions are not listed and one sent is refused as unknown

  @unit
  Scenario: Every permission an action names is asked for
    Given a key that may manage evaluations and may not read traces
    When Langy asks for the matching traces
    Then the key is refused
