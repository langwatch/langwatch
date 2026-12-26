Feature: Edit with Langy in the online evaluation editor
  Under What to evaluate, and under the query on an evaluator's page, "Edit with Langy" takes a
  change in plain words, such as "only the ones that failed", and writes it into the evaluation's
  LangWatchQL statement. The new statement is checked as a typed one is before it is shown: one
  that fails the check is never applied. What Langy changed is lit, and stays only while the
  member keeps it. ADR-235.

  Background:
    Given a project with release_online_evaluations_editor on

  # ─── The rewrite ────────────────────────────────────────────────────────

  @unit
  Scenario: Langy answers a new statement that the query check accepts
    Given a statement over traces and the request "only the ones that cost more than 1 dollar"
    When Langy is asked to change the statement
    Then the answer is the new statement
    And it was checked at the level and the schedule the statement runs at

  @unit
  Scenario: A statement the check refuses goes back to Langy once with the reasons
    Given Langy's first statement names a column that does not exist
    When Langy is asked to change the statement
    Then Langy is asked again with that statement and the check's reasons
    And the second statement is answered when the check accepts it

  @unit
  Scenario: A statement refused twice is answered as refused, with the reasons
    Given both of Langy's statements are refused by the check
    When Langy is asked to change the statement
    Then the answer is refused with the last reasons and carries no statement

  @unit
  Scenario: A request the statement already answers, or none can, changes nothing
    When Langy says the statement already asks for it, or returns the statement as it was
    Then the answer is unchanged because it already asks for it
    And when Langy says no statement can ask for it, the answer is unchanged because it cannot

  @unit
  Scenario: Spacing inside quoted text is part of what a statement asks
    Given a statement whose condition holds a quoted value with two spaces
    When Langy answers the same statement with one space there
    Then the answer is the new statement
    And a statement that differs only in line breaks still counts as the same

  @unit
  Scenario: A batch is read as the view its own FROM names
    Given a batch over traces that names conversations in a value, a comment or a nested query
    When Langy is asked to change the statement
    Then its instructions keep the statement on traces and the bounds of its window

  @unit
  Scenario: Langy reads the project's own names
    Given span names, metadata keys and online evaluations the project has
    When Langy is asked to change the statement
    Then its instructions list them, and the columns of the views a statement may read
    And they leave out the columns the project cannot read

  @unit
  Scenario: The instructions say which JSON fields to answer with
    When Langy's instructions are written at trace, conversation and batch level
    Then they ask for a JSON object and name its two fields
    And a conversation keeps ConversationId, and a batch keeps the bounds of its window

  @unit
  Scenario: Every condition Langy is shown reads back in words
    When the conditions its instructions give as examples are read by the editor
    Then each one is said in words at the item it is given for

  @unit
  Scenario: A model failure while editing with Langy is an AI call failure
    When the project's model times out, refuses or answers without a valid statement
    Then it is refused with ai_call_failed for "Edit with Langy"
    And only a timeout or an outage is retryable
    And a project with no model is refused with model_not_configured

  @unit
  Scenario: A failure of LangWatch's own while editing with Langy is not blamed on the model
    When the project's evaluations cannot be read from the database
    Then the failure is passed on as it is

  @unit
  Scenario: Edit with Langy is refused without the online evaluations editor
    Given a project with release_online_evaluations_editor off
    When Langy is asked to change a statement
    Then the answer is refused with query_fields_unavailable
    And the project's model is never called

  @unit
  Scenario: Edit with Langy needs the permission to manage evaluations
    Given a member who may only view evaluations
    When they ask Langy to change a statement
    Then the request is refused and the project's model is never called

  # ─── The editor ─────────────────────────────────────────────────────────

  @integration
  Scenario: Asking Langy lights the condition it added
    Given a new online evaluation in Simple
    When the member presses Edit with Langy, writes a request and presses Ask
    Then the sentence says the new condition, lit
    And the conditions that were there are not lit
    And Keep and Undo show in place of the request

  @integration
  Scenario: The query tab lights the lines Langy changed
    Given Langy changed the statement from the Query tab
    Then the lines it added are lit and the others are not

  @unit
  Scenario: Only the lines Langy changed are lit
    When a statement gains one condition line
    Then only that line is lit
    And a line that only moved, or gained a trailing comma, is not

  @integration
  Scenario: Keep leaves the statement as Langy wrote it
    When the member presses Keep
    Then nothing is lit and Edit with Langy shows again
    And saving writes Langy's statement

  @integration
  Scenario: Undo brings back the statement and the tab
    Given Langy's statement opened the Query tab from Simple
    When the member presses Undo
    Then the statement is the one the member had
    And Simple shows again, also when Langy's statement said more than the words can show

  @integration
  Scenario: A change the words cannot say opens the Query tab
    When Langy's statement holds a condition the sentence cannot say
    Then the Query tab opens with its line lit
    And the member can still go back to Simple

  @integration
  Scenario: Typing over Langy's statement keeps it
    Given Langy changed the statement
    When the member edits the statement
    Then Keep and Undo go away and nothing is lit
    And the tab Langy's statement opened stays open
    And typing Langy's statement back does not bring Keep and Undo back

  @unit @integration
  Scenario: A condition Langy only took out is named under the query
    When Langy's statement leaves out a condition and adds nothing
    Then the row with Keep and Undo says which condition was removed
    And a removed line that is no condition is said as written

  @unit @integration
  Scenario: How many match shows beside Keep and Undo
    Given the cost estimate counted the new statement
    Then the row says how many conversations or traces a day match
    And while it counts, the row says it is counting
    And when only some matches were checked and none counted, it says none of those checked match

  @integration
  Scenario: A statement that fails the check is not applied and says why
    When Langy's statement is refused by the check
    Then the statement is the one the member had
    And the check's reason shows, with the request still there to change

  @integration
  Scenario: A request that changes nothing says so
    When Langy answers that the statement already asks for it, or that none can
    Then one line says which, with the request still there to change

  @integration
  Scenario: A failed ask shows the error and can be asked again
    When the project's model is down
    Then the error shows with a way to retry
    And a project with no model is told to set one, with no retry

  @integration
  Scenario: An answer for a statement that changed meanwhile is not applied
    Given Langy is reading the statement
    When the member edits it before Langy answers
    Then the member's edit stays
    And one line says to ask again

  @integration
  Scenario: An answer does not take the keyboard from another field
    Given Langy is reading the statement
    When the member types in another field and Langy answers
    Then Keep and Undo show and the member goes on typing in that field

  @integration
  Scenario: Closing the request drops the answer
    Given Langy is reading the statement
    When the member closes the request
    Then the statement stays as it was when Langy answers

  @integration
  Scenario: A batch sends the statement bounded by its window
    Given an evaluation that judges batches
    When the member asks Langy for a change
    Then Langy reads the statement with its window's bounds, and the schedule

  @integration
  Scenario: Edit with Langy shows only to a member who may manage evaluations
    Given a member who may not manage evaluations
    Then Edit with Langy does not show
