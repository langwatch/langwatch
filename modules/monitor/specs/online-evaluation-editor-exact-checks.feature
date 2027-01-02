Feature: Exact checks in the online evaluation editor
  Exact checks is one tile of How to judge with three checks inside. Exact match compares the output
  with the expected output. Text rules looks for text or a pattern in the input or the output. Query
  result reads a column of the query (online-evaluation-editor-how-to-judge.feature). Exact match and
  Text rules are the evaluators langevals/exact_match and langevals/basic, edited as plain choices.
  Their program can be opened and changed (ADR-287): the first change turns the evaluator into the
  member's own code, on the same evaluator, and a way back returns to the check.

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  # The tile

  @integration
  Scenario: Exact checks opens on the check the query can run
    When the member picks Exact checks over a query that selects no expected_output
    Then the check is Text rules, with Exact match and Query result beside it
    And nothing is said to be missing

  @integration
  Scenario: Exact checks opens on Exact match where the query selects what it compares
    When the member picks Exact checks over a query that selects expected_output
    Then the check is Exact match, ignoring case, outer spaces and punctuation

  @integration
  Scenario: Exact checks opens on the check picked last
    Given the member picked Exact match over a query that selects no expected_output
    When the member picks LLM judge, then Exact checks again
    Then the check is Exact match

  @integration
  Scenario: Switching the check keeps what each one holds
    Given the member stopped ignoring punctuation in Exact match and wrote a rule in Text rules
    When the member switches to Query result, then to each of the two again
    Then the switch is still off and the rule is still there

  # Saving

  @integration
  Scenario: Exact match saves its switches
    Given the query selects output and expected_output
    When the member stops ignoring upper and lower case and saves
    Then the evaluator is written as langevals/exact_match, comparing case and overlooking the rest
    And the online evaluation has no daily cap, as no model is called

  @integration
  Scenario: Exact match asks for the expected output
    Given the query selects only the trace's input and output
    When the member picks Exact match and presses Save
    Then nothing is written
    And Exact match asks to pick the two fields to compare

  @integration
  Scenario: Exact match shows the two fields it compares and takes another
    Given the query selects only the trace's input and output
    When the member picks Exact match
    Then Compare shows the output beside an empty field
    And picking a field there selects it as expected_output, and nothing is missing any more
    And clearing a field takes it out of the query

  @integration
  Scenario: Exact match says why its two fields are off
    Given the query says more than its words can show, or has an issue
    When the member picks Exact match
    Then both fields under Compare are off, with the reason under them
    And Open Query there opens the query, where they are written

  @integration
  Scenario: A field Text rules reads is added with one press
    Given a query that selects only the output, and a rule on the input
    When the member presses Add input
    Then the query selects the input and nothing is missing any more

  @integration
  Scenario: Text rules saves its rules
    When the member writes that the output does not contain "as an AI" and adds a rule on the input
    And the member saves
    Then the evaluator is written as langevals/basic with both rules in order

  @integration
  Scenario: An empty rule is refused
    When the member picks Text rules and presses Save without writing a text
    Then nothing is written
    And Text rules says to write the text of each rule

  @unit
  Scenario: Text rules with no rule is refused
    Given every rule was removed
    Then the check says to add at least one

  @unit
  Scenario: A rule is asked only for the variable it reads
    Given the query selects only the output
    Then a rule on the output saves
    And a rule on the input says the query does not select it

  @integration
  Scenario: A check that cannot be saved leaves the daily cap as it was
    Given a saved online evaluation with an LLM judge and a daily cap
    When the member picks Exact match and saves, and the server refuses the evaluator
    Then the online evaluation keeps its daily cap
    And a second save writes the evaluator, and only then lifts the cap

  @integration
  Scenario: The daily cap stays while a label still runs the judge
    Given a saved online evaluation on the label production, with an LLM judge and a daily cap
    When the member picks Exact match and saves without moving the label
    Then the new version is written and the online evaluation keeps its daily cap

  @integration
  Scenario: The daily cap stays when the labels could not be read
    Given a saved online evaluation on the label production, with an LLM judge and a daily cap
    And the evaluator's versions and labels could not be read
    When the member picks Exact match and saves
    Then the new version is written and the online evaluation keeps its daily cap

  @integration
  Scenario: A daily cap that could not be lifted counts as unsaved
    Given a saved online evaluation with an LLM judge and a daily cap
    When the member picks Exact match and saves, and lifting the daily cap fails
    Then leaving the page asks about unsaved changes
    And a second save lifts the cap

  @integration
  Scenario: The daily cap is lifted once the label moves to the check
    Given a saved online evaluation on the label production, with an LLM judge and a daily cap
    When the member picks Exact match and saves, moving the label to the new version
    Then the online evaluation keeps its daily cap until the label has moved
    And it is then saved with no daily cap

  @integration
  Scenario: A check is never live over a query that lacks what it reads
    Given a saved online evaluation with an LLM judge, whose query selects only the output
    When the member adds expected_output, picks Exact match and saves
    Then the query is saved before the new version, and nothing more is written if that fails

  @integration
  Scenario: A check the server would refuse leaves the query as it was
    Given a saved online evaluation with an LLM judge, whose query selects only the output
    When the member adds expected_output, picks Exact match and saves, and a guardrail needs the judge
    Then the save is refused before the query is saved, so the judge keeps the query it reads

  # Cost

  @integration
  Scenario: The cost strip shows no model calls for a check that calls no model
    Given an LLM judge, whose model calls a day the cost strip shows
    When the member picks Exact match, Text rules, Query result, then code of their own
    Then with none of them does the cost strip show model calls or name a model
    And it shows the matched traces and the estimated cost with each

  # Saved evaluators

  @unit
  Scenario: A saved exact match or basic evaluator opens on its check
    Given evaluators saved as langevals/exact_match and langevals/basic
    Then each opens on its switches or its rules, a setting saved empty reading as its default
    And saving it unchanged writes the same evaluator, with the settings the form does not show

  @unit
  Scenario: A rule keeps what the form does not show
    Given a langevals/basic evaluator whose rule holds a key the form does not know
    When another rule is added and the evaluator is saved
    Then the rule still holds that key
    And a rule saved with no field reads the output

  @unit
  Scenario: A check whose settings cannot be shown is read only
    Given a langevals/basic evaluator with a rule of a kind the editor does not know
    Then the editor shows it as it is and writes nothing over it

  @integration
  Scenario: A saved query result evaluation opens on Query result
    Given a saved online evaluation whose evaluator reads a column of the query
    When the member opens it
    Then Exact checks is picked on Query result, with its column and result type

  # Its code

  @integration
  Scenario: Show code opens the whole program
    Given the member picked Exact match
    When the member presses Show code
    Then the code box shows the program with the switches as they stand, helpers included
    And turning a switch changes the program shown
    And Hide code closes it

  @integration
  Scenario: Changing the code makes it the member's own
    Given a saved exact match evaluation with its code shown
    When the member changes the code
    Then Code is picked and a note says "This is now your own code."
    And saving updates the same evaluator as code, with a new version

  @unit
  Scenario: Code left as it was stays the check
    When the code box hands back the program unchanged
    Then the check is still picked and nothing is the member's own code

  @unit
  Scenario: The member's own code takes what the query passes
    Given a query that selects input, output and expected_output
    When the member changes the code of Exact match, which takes only two of them
    Then the changed code takes all three
    And code whose variables the member changed is left as written

  @unit
  Scenario: The member's own code asks only for what the check read
    Given a text rule on the output and a query that selects only the output
    When the member changes the code of Text rules, whose program takes input and output
    Then the changed code takes the output alone
    And a variable a rule reads stays when the query does not select it

  @unit
  Scenario: The member's own code is not saved without what it takes
    Given a query that selects only the output
    When the member changes the code of Exact match, which takes the expected output too
    Then the code says the query does not select expected_output, and cannot be saved
    And it can once the code gives expected_output a default, or no longer takes it

  @unit
  Scenario: A query variable never hides a name the code uses
    Given a query that also selects a column named answer
    When the member changes the code of Exact match, whose program calls its own answer
    Then the code still takes output and expected_output alone

  @integration
  Scenario: Going back to the check drops the changes
    Given the member changed the code of Exact match
    When the member presses Back to Exact match
    Then a dialog says the changes are dropped
    And once confirmed Exact match is picked with its switches as they were

  # Where it shows

  @unit
  Scenario: The lists name an exact check as the editor does
    Then an evaluation running exact match, text rules or a query result has the badge Exact checks
    And an evaluator's card draws the same mark

  @unit
  Scenario: Compare shows what changed in an exact check
    Given two versions of an exact match and two of text rules
    When the member compares each newer one
    Then the first shows the switch that changed, the second the rules before and after
