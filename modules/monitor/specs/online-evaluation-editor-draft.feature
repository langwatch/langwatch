Feature: The online evaluation editor keeps one draft
  As a member writing an online evaluation
  I want every field I set to be one draft, whatever wrote it
  So that a change made for me from outside the page and my own typing never overwrite each other

  Background:
    Given the online evaluation editor is open

  # Edits

  @unit
  Scenario: Each edit of the draft marks the fields it changed
    When I change the name and then the prompt
    Then each is marked with the revision it changed at
    And no other field is marked

  @unit
  Scenario: An edit that changes nothing leaves the draft as it was
    When a field is set to the value it has
    Then the draft and its revision stay the same

  @unit
  Scenario: Two edits of different judge settings both stay
    Given the prompt changed while a model menu was open
    When I pick a model from the menu
    Then the judge has the new prompt and the new model

  @unit
  Scenario: The prompt following the query is no change of the member's
    When a renamed variable moves into the prompt by itself
    Then the prompt reads the new name
    And no field is marked as changed

  @unit
  Scenario: A model filled in by itself is no change of the member's
    When the project's default model fills in the judge's empty model
    Then the judge has that model
    And no field is marked as changed

  @unit
  Scenario: Going back to a level brings back the query it had
    Given I wrote a query at trace level in words
    When I switch to conversation level and back
    Then the query is the one I wrote

  @unit
  Scenario: A query beyond words stays as written when the level changes
    Given a query the words cannot hold
    When I switch to conversation level
    Then the query text is unchanged

  # One set of field names with the API

  @unit
  Scenario Outline: A draft written as API fields and opened again saves the same judge
    Given a draft judged by <engine>
    When it is written as the API's fields and opened from them
    Then a save writes the same evaluator

    Examples:
      | engine           |
      | an LLM judge     |
      | a decision model |
      | code             |
      | a query column   |
      | PII detection    |
      | topic clustering |

  @unit
  Scenario: A draft on a saved evaluator names it instead of a judge
    Given a draft that runs an evaluator the project already has
    When it is written as the API's fields
    Then they hold the evaluator's id and no judge

  # The page

  @integration
  Scenario: Drafts of different evaluations stay apart
    Given two drafts are open, one per online evaluation
    When I change the query of one
    Then the other keeps its query

  @integration
  Scenario: A draft opened again starts from what is saved
    Given I changed a query and left the page without saving
    When I open the same evaluation again
    Then the editor shows the saved query

  @integration
  Scenario: Another start for a new evaluation never shows the draft before it
    Given I wrote a query for a new evaluation
    When the page opens a new evaluation from a template
    Then the first thing drawn is the template's query

  @integration
  Scenario: A change made to the draft from outside the page shows on it
    When the draft's query is changed from outside the page
    Then the page shows the new query and checks it
