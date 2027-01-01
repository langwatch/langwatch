Feature: The evaluator editor
  An evaluator edited on its own page: How to judge on the left, Test it on the right. Both are the
  online evaluation editor's parts, so the prompt, the engines and the query look and work the same
  in both. The variables are the ones the judge reads: {{name}} in its prompt, or the parameters of
  its code. Test it is a table of rows with one column per variable. Its rows come from traces, a
  dataset, an online evaluation that uses the evaluator, or are typed by hand, and any cell can be
  edited. A run judges the rows with the unsaved evaluator (evaluation/specs/evaluator-test-on-rows.feature).
  An online evaluation's query is the same query here and in its own editor: changing it here
  changes it there on save.

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens an evaluator's page

  # How to judge

  @integration
  Scenario: A new evaluator starts as an LLM judge
    When the page opens on a new evaluator
    Then How to judge has LLM judge picked, with a prompt reading input and output
    And it offers LLM judge, Decision model, Code, Exact checks, PII detection and Specialised model
    And it does not offer Topic clustering, which reads a whole window
    And Exact checks holds Exact match and Text rules there, without Query result, which reads a query

  @integration
  Scenario: A price shows once a decision model is picked
    When the member picks Decision model and no model yet
    Then no price shows beside the model or under Test it
    And once a decision model is picked, its price per 1,000 decisions shows beside it

  @integration
  Scenario: Specialised model opens the ready-made evaluators
    When the member picks Specialised model
    Then the drawer with the ready-made evaluators opens and the picked engine does not change

  @unit
  Scenario: The variables are the ones the judge reads
    Then a prompt gives one variable per {{name}} in it, each once
    And messages give the variables of every message
    And code gives the parameters of its __call__, without self
    And code with several classes gives those of the first, which is the one that runs
    And a class inside another class or a function is not that one
    And code that takes **kwargs keeps its saved inputs beside the parameters it names
    And a name in a parameter's type or default is not one
    And PII detection gives input and output, Text rules what their rules read, Exact match the output and expected output
    And a prompt that names no variable gives input and output, as the judge is sent both

  @unit
  Scenario: Code that takes nothing cannot be saved
    Given a code evaluator saved with the input output
    When its __call__ is changed to take only self
    Then the code asks for a variable to read
    And code whose __call__ cannot be read keeps the inputs it was saved with

  @integration
  Scenario: Typing a variable in the prompt adds its column
    When the member adds {{policy}} to the prompt
    Then Test it shows a policy column with an empty cell per row

  # Test it

  @integration
  Scenario: Rows come from recent traces
    Given a new evaluator
    Then Test it lists recent traces, one per row, with their input and output
    And the query over them can be edited in words or as a statement

  @integration
  Scenario: A field is picked for a variable the query does not select
    Given the prompt reads {{policy}} and the query does not select it
    When the member picks a field for the policy column
    Then the query selects that field as policy

  @integration
  Scenario: A field is named by the view the query reads
    Given an online evaluation's query over traces that Simple cannot show in full
    When the member picks Conversation under Test it, and the query stays
    Then the input column still says it reads the trace's input
    And the prompt stays as written

  @unit
  Scenario: A dataset column is matched to each variable by name
    Given a dataset with the columns question, input and expected_output
    Then input reads the input column and output reads nothing until a column is picked
    And the expected answer reads expected_output, unless a variable already reads it
    And a column picked by hand is kept while the dataset has it
    And a cell a row does not have is empty, whatever its column is named

  @integration
  Scenario: Rows come from a dataset
    When the member picks a dataset under Examples from
    Then each dataset row is a row, with its columns matched to the variables
    And picking another column for a variable changes that variable's cells

  @integration
  Scenario: A dataset with more rows than are shown says how many it has
    Given a dataset of 5,000 rows of which the first are shown
    Then the number shown and 5,000 are said beside the row count
    And a dataset shown in full says nothing

  @integration
  Scenario: A cell is edited and the row judged as edited
    When the member changes a cell and presses Run
    Then the row is judged on the changed text

  @integration
  Scenario: A cell closed with Escape keeps the focus
    When the member opens a cell and presses Escape
    Then the cell has the focus
    And leaving it with Tab moves the focus on

  @unit
  Scenario: A long list of rows is judged whole
    Given more than 100 rows
    When the member presses Run
    Then every row is judged, at most 10 at once

  @integration
  Scenario: Rows are typed by hand
    When the member picks Typed rows and fills in a row with an expected answer
    And presses Run
    Then that row is judged and compared with the expected answer

  @integration
  Scenario: Saving a shared judge as an agent judge says what it does to those that run it
    Given a judge a guardrail and an online evaluation on every match without a daily cap run
    When the member picks Agent judge and opens the save dialog
    Then the guardrail's row says it stops working
    And the evaluation's row says it judges every match, with up to 8 model calls each
    And a row that keeps its version says neither

  @integration
  Scenario: Run judges the rows with the unsaved evaluator
    Given the member changed the prompt and did not save
    When the member presses Run
    Then every row is judged with the changed prompt
    And the line over the table counts the answers, with what the run cost and took

  @integration
  Scenario: Run judges the rows with the examples the evaluator learns from
    Given a saved judge that holds an example of a corrected result
    When the member changes the prompt and presses Run
    Then every row is judged with the changed prompt and the example

  @unit
  Scenario: A trace's row is judged with the trace's files
    Given a row read from a trace
    Then the row is sent with its trace, also after a cell was edited
    And a row of a conversation, a dataset or typed by hand names no trace

  @unit
  Scenario: A changed cell of a trace's row keeps the trace's files
    Given a row read from a trace
    When the member changes a cell
    Then the row is sent with the text that cell had in the trace
    And typing it back, or changing a row of no trace, sends none

  @unit
  Scenario: A trace that is an image alone can be judged
    Given a row read from a trace whose input and output have no text
    Then an LLM judge can be run on it and is sent both as empty
    And another engine, a conversation's row and a typed row with no value cannot be run

  @integration
  Scenario: Code runs before it is saved
    Given a new evaluator with Code picked
    When the member writes code and presses Run
    Then the written code is sent with the rows

  @unit
  Scenario: The line over the table counts the answers
    Given rows answered pass, pass, fail and error, one of them unlike its expected answer
    Then the counts read Pass 2, Fail 1, Error 1 and Differs 1
    And scores read as their lowest and highest

  @integration
  Scenario: An answer shows what it was before the change
    Given the rows were judged
    When the member changes the prompt and runs them again
    Then a row whose answer changed says what it was

  @unit
  Scenario: An answer goes stale when its row or the judge changes
    Given an answered row
    Then changing a value, the expected answer or the judge makes the answer stale
    And changing it back makes it current again

  @integration
  Scenario: A row opens with what the judge read and why it answered
    When the member opens a judged row
    Then it shows the answer, the judge's reason and each variable in full
    And the row can be run alone, and the next and previous rows opened

  @integration
  Scenario: A row is not run alone while the others run
    Given a run that judged the opened row and is still judging another
    Then Run this row is off until that run ends

  @integration
  Scenario: A row is added to a dataset
    When the member opens a row and picks Add to dataset
    Then the drawer that adds to a dataset opens with the row's values, named as the variables
    And an expected answer goes along as expected_output, and a trace's id as trace_id

  @unit
  Scenario: The expected answer is stored when a variable has its name
    Given the judge reads {{expected_output}}
    When the member adds a row with an expected answer to a dataset
    Then the expected answer goes along as expected_answer

  @integration
  Scenario: A row that cannot be added to a dataset
    Then Add to dataset is off on a row with no value
    And a member who may not add to datasets is not offered it

  @integration
  Scenario: The rows are kept while a dataset is made for them
    When the member adds a row to a dataset and makes a new dataset for it
    Then the drawer still holds the row when it comes back

  @integration
  Scenario: Run waits for a judge that can run
    Given the prompt is empty
    Then Run is off and says what is missing

  @integration
  Scenario: A row that could not be judged says so
    Given the test is refused
    When the member presses Run
    Then the page says the test could not run and offers to run it again

  @integration
  Scenario: Rows that cannot be read offer a retry
    Given the traces or the dataset cannot be read
    Then Test it says so with a Retry, and typed rows still run

  # The query an online evaluation shares

  @integration
  Scenario: An evaluator an online evaluation uses opens on that evaluation's query
    Given an online evaluation uses the evaluator
    When the page opens
    Then Test it reads that evaluation's query, as its own editor shows it

  @integration
  Scenario: An online evaluation's conditions decide its rows too
    Given an online evaluation judges only what its query matched and its Only when conditions let through
    When the page opens
    Then Test it lists the matches that meet the conditions
    And with none, it says how many matches were checked, or that all were and none meets them
    But conditions that do not apply yet leave no row out

  @integration
  Scenario: An online evaluation's conditions show under its query
    Given an online evaluation with conditions under Only when
    When the page opens
    Then each condition reads in words under the query, such as Metadata channel is "web"
    And they cannot be changed here, but Edit opens the online evaluation's own editor
    And conditions that do not apply yet say "Not active yet"
    And a stored condition that cannot be read says that nothing is judged
    But no conditions show for an online evaluation without any, or for a query of the member's own

  @unit @integration
  Scenario: A list no run can read says that nothing is judged
    Given an online evaluation whose stored list holds an unknown rule or an empty value
    When the page opens
    Then the conditions under its query say they cannot be read, so nothing is judged
    And Test it lists no trace

  @integration
  Scenario: Saving a changed query changes the online evaluation
    Given Test it reads an online evaluation's query
    When the member changes the query
    Then the query says saving also changes the online evaluation
    When the member saves
    Then only the query is sent, so the online evaluation's other settings stay as they are
    And no evaluator version is written, as the judge did not change

  @integration
  Scenario: Edit with Langy changes the query an online evaluation shares
    Given Test it reads an online evaluation's query
    When the member asks Langy for a change and Langy answers a query the check accepts
    Then Test it reads that query, with Keep and Undo under it
    And the query says saving also changes the online evaluation
    When the member presses Undo
    Then the query is the online evaluation's again and nothing is left to save

  @integration
  Scenario: Saving keeps the query Langy changed
    Given Langy changed the query under Test it
    When the member saves without pressing Keep
    Then the online evaluation gets Langy's query
    And nothing is lit and Edit with Langy shows again

  @integration
  Scenario: A save under way does not end a change Langy makes after it
    Given the member saves a changed query
    When Langy changes the query before the save is done
    Then Keep and Undo stay once it is done

  @integration
  Scenario: Langy's change outlives an open row and another source
    Given Langy changed the query under Test it
    When the member opens a row and goes back, or picks another source and comes back
    Then Keep and Undo still show and Undo brings the query back
    And a request Langy is still reading is applied once it answers

  @integration
  Scenario: A changed query is saved on the online evaluation as it was opened
    Given Test it reads an online evaluation's query
    When the member changes the query and saves, then changes it again and saves
    Then the first save names the time the evaluation was last changed when it was opened
    And the second names the time of the first

  @integration
  Scenario: A query changed elsewhere since it was opened is not saved over
    Given another member saved the online evaluation after the page opened on it
    When the member saves a changed query and a changed prompt
    Then the save is refused because the online evaluation changed
    And no evaluator version is written and the member's changes stay on the page

  @integration
  Scenario: A query of the member's own is never saved
    Given Test it reads Traces
    When the member changes the query and saves
    Then no online evaluation is written

  @unit
  Scenario: Only a query that gives the judge its variables is offered
    Then an online evaluation with a query selecting variables is offered as a source
    And a guardrail, one without a query and one reading a column by itself are not

  # Save

  @integration
  Scenario: A new evaluator is saved
    When the member names it and presses Save
    Then the evaluator is written with its judge and the page becomes that evaluator's page

  @integration
  Scenario: A name is typed with an input method
    When Enter picks a character while the name is being typed
    Then the name stays a field
    And the next Enter closes it, with the focus on Edit name

  @integration
  Scenario: A new evaluator is not edited while it is written
    When the member saves a new evaluator
    Then its name and its judge cannot be changed until it is written
    And they can be again when the save fails

  @integration
  Scenario: What was tested stays after the first save
    Given a new evaluator with typed rows that were judged
    When the member saves it
    Then the evaluator's page opens on Typed rows, with the rows and their answers
    And the answers of code still stand, as saving it changes nothing the judge reads
    And a query of the member's own over their traces is kept as well

  @integration
  Scenario: An evaluator opened later starts with a clean test
    Given a new evaluator was saved with typed rows and its page was left
    When the page opens on it again
    Then Test it starts as it does for any saved evaluator

  @integration
  Scenario: A new evaluator from a template
    When the page opens with ?template=ID
    Then the name, the judge and the query are the template's
    And saving records the template

  @integration
  Scenario: Save says what is missing
    When the member presses Save on an evaluator without a name or a prompt
    Then nothing is written and both are marked

  @integration
  Scenario: Saving a changed judge writes a version
    Given a saved evaluator at v3
    When the member changes the prompt and presses Save changes
    Then a dialog named Save as v4 asks what changed
    And it lists the online evaluations and guardrails that get v4 and those that stay on v3
    When the member saves
    Then the evaluator is written once, with the message

  # The examples a judge learns from (ADR-283)

  @integration
  Scenario: A correction is added to the judge's examples
    Given a saved judge without examples, and two results of it the team corrected
    When the member opens Add from reviews, ticks one and adds it
    Then it is listed under Examples with what was judged, what it should be and the note
    And Run judges the rows with it, and nothing is saved
    And Add from reviews offers the other one alone

  @integration
  Scenario: Added and removed examples are saved as one version
    Given a saved judge that holds an example
    When the member removes it, adds a correction and changes the prompt
    Then the save dialog says 1 example added, 1 removed
    When the member saves
    Then the evaluator is written once, with the prompt, the example added and the one removed

  @integration
  Scenario: The page shows the answer a save stored
    Given a correction added to the judge that changed before the save
    When the member saves
    Then the example shows the answer and note the evaluator now holds

  @integration
  Scenario: An example the result type cannot answer leaves with the save
    Given a saved pass or fail judge that holds an example
    When the member changes the result type to Score
    Then the example says it is not used with this result type
    And the save dialog says 1 example removed
    When the member saves
    Then the evaluator is written without the example and it is no longer listed

  @unit
  Scenario: An example says why the judge does not use it
    Given a judge being edited that holds a pass or fail example, a label and a score
    When the judge scores from 0 to 1, or picks from a list without that label
    Then an example of another result type says it is not used with this result type
    And a score of 5 says the judge scores from 0 to 1
    And the label says its answer is not in the list

  @integration
  Scenario: A judge takes no more examples than it can hold
    Given a saved judge that holds 7 of 8 examples, and two corrections
    When the member ticks one correction
    Then the other cannot be ticked
    And once it is added, Add from reviews is off until an example is removed

  @integration
  Scenario: A ticked correction that is gone no longer counts
    Given a judge with room for one more example, and one of two corrections ticked
    When the list is read again without the ticked one
    Then nothing is ticked, and the other one can be ticked and added

  @integration
  Scenario: Examples are not shown where there are none to use
    Given a new evaluator, or a saved one without examples and without corrections
    Then the page shows no Examples

  @integration
  Scenario: Corrections are read only for a member who can add them
    Given a member who may not change evaluations, read traces or read annotations
    When the member opens a saved evaluator that holds an example
    Then the example is listed, the corrections are not read and none can be added

  @integration
  Scenario: Corrections leave the page with the permission to read them
    Given a saved judge whose corrections are listed
    When the member may no longer read traces
    Then none can be added, and the examples the judge holds stay

  @integration
  Scenario: Adding a correction says who can read its text
    Given a saved judge and a result of it the team corrected
    When the member opens Add from reviews
    Then it says the judged text is copied for everyone who can open the evaluator

  @integration
  Scenario: Older corrections left out of the list are said to be
    Given a saved judge with more corrections than are listed
    Then Add from reviews says only recent ones are listed
    And without a recent one, Examples says older ones are not listed

  @integration
  Scenario: An example whose correction was deleted leaves the page
    Given a judge being edited with two added corrections, one since deleted
    When the member saves and the save is refused
    Then that example leaves the page and the corrections are read again
    And the next save writes the other one

  @integration
  Scenario: Corrections that cannot be read offer a retry
    Given a saved evaluator whose corrections cannot be read
    Then Examples says so and offers a retry

  @integration
  Scenario: A label is moved to the new version
    Given a guardrail follows the label production, which points at v3
    When the member ticks moving production in the save dialog and saves
    Then production points at v4

  @integration
  Scenario: The save dialog names a variable a query does not select
    Given an online evaluation's query selects input and output
    When the member adds {{policy}} to the prompt and presses Save changes
    Then the dialog says that evaluation's query does not select {{policy}}

  @integration
  Scenario: A save that stops half way finishes on the next press
    Given the version is written and moving the label fails
    When the member saves again
    Then the label is moved and no second version is written

  @integration
  Scenario: A query saved before the evaluator failed is not written again
    Given the query is saved and writing the version fails
    When the member saves again
    Then only the version is written

  @integration
  Scenario: A judge the server would refuse leaves the query as it was
    Given a guardrail could not run the changed judge
    When the member saves a changed query and the changed judge
    Then the save is refused before the query is saved, and the page keeps both changes

  @integration
  Scenario: Leaving with a label left to move asks first
    Given the version is written and moving the label fails
    Then leaving the page asks first, until the label is moved

  @integration
  Scenario: A label left to move follows a save that only renames
    Given the version was written and moving the label failed
    When the member renames the evaluator and saves
    Then the label is moved to the version that save wrote

  @integration
  Scenario: The save dialog waits for the versions
    Given the evaluator's versions are still being read
    When the member presses Save changes on a changed judge
    Then the dialog opens once they are read, with the version it will write

  @integration
  Scenario: The save dialog says when the versions cannot be read
    Given the evaluator's versions cannot be read
    When the member presses Save changes on a changed judge
    Then the dialog says so and names no evaluation that gets the version
    And the evaluator can still be saved

  @integration
  Scenario: The evaluator's uses are listed
    Given two online evaluations and a guardrail use the evaluator
    Then they are listed as Online evaluations and guardrails, with the version each runs

  # What the page cannot open

  @integration
  Scenario: An evaluator that is gone says so
    When the page opens on an evaluator the project does not have
    Then it says the evaluator does not exist anymore

  @integration
  Scenario: A failed read offers a retry
    When the evaluator cannot be read
    Then the page says so and offers Retry

  @integration
  Scenario: An evaluator the page cannot write opens in the drawer
    When the page opens on a ready-made evaluator
    Then it offers to open the drawer and edits nothing
