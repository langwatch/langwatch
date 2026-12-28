Feature: The editor opens every online evaluation, however old
  As a LangWatch user with online evaluations set up before the editor
  I want each of them to open in the editor
  So that no evaluation is left without a way to edit it

  An evaluation without a query opens on the query the upgrade gives its level: it matches
  everything there and selects no variable, so its conditions and its own mappings go on deciding
  what it judges (ADR-274). Where a save would change when it judges, the editor says so before
  the member saves.

  @unit
  Scenario: An evaluation without a query opens on the query of its level
    Given a trace-level and a conversation-level evaluation without a query, each with conditions
    When each is opened
    Then its query matches every trace, or every conversation, and selects no variable
    And its conditions are kept and apply on top of the query
    And its judge reads its own mappings

  @integration
  Scenario: An old edit address opens the online evaluation's edit page
    Given a link to /:project/evaluations/:id/edit, or to /choose under it
    When the member opens it
    Then the browser goes to /:project/online-evaluations/:id/edit of the same evaluation

  @integration
  Scenario: Saving an evaluation without a query keeps what it judges
    Given a trace-level evaluation without a query, with a condition and its own mappings
    When the member opens its edit address and saves without a change
    Then the save names the query of its level, the same conditions, mappings, check type and evaluator
    And no evaluator version is written
    And nothing is said to change

  @unit
  Scenario: An idle time in whole minutes becomes the quiet minutes
    Given a conversation-level evaluation that judges after 5 minutes without a new trace
    When it is opened
    Then its conversations end after 5 quiet minutes
    And it says before a save that a conversation ends at its latest trace by time, and that a late end is not judged

  @unit
  Scenario: A sampled conversation evaluation says a save samples it another way
    Given a conversation-level evaluation without a query that judges a fifth of what it matches
    When it is opened
    Then it says before a save that the sample is taken by conversation, so other conversations are judged
    And a trace-level one says nothing of its sample

  @integration
  Scenario: The editor says before a save when it changes when conversations are judged
    Given a conversation-level evaluation that judges on every new trace
    When the member opens its edit address
    Then the form says at the top, before any save, that a save makes it judge each conversation once, when it ends

  @unit
  Scenario: An idle time the editor cannot hold is rounded up and said
    Given conversation-level evaluations waiting 90 seconds, and longer than a week
    When each is opened
    Then the first ends after 2 quiet minutes and the second after a week
    And each says before a save how long it waits today and how long it would wait

  @unit
  Scenario: Conditions that cannot be read are said to be removed by a save
    Given an evaluation whose saved conditions cannot be read
    When it is opened
    Then it opens with no condition and says before a save that saving removes them

  @unit
  Scenario: An evaluation without its evaluator can still be edited
    Given one evaluation whose evaluator was deleted, one set up before evaluators were saved, and one of those with a check the form cannot read
    When each is opened
    Then the first and the last leave How to judge to pick and say why
    And the second shows its judge and says a save creates its evaluator

  @integration
  Scenario: An evaluation still running a deleted evaluator is saved on a new one
    Given an evaluation that goes on running an evaluator deleted since, on a deploy label
    When the member opens its edit address and saves
    Then the form shows how it judges and says before the save that it creates an evaluator
    And the evaluation runs the new evaluator's latest version, and the deleted one gets no version

  @integration
  Scenario: The first evaluator of an older evaluation keeps its stored settings
    Given an evaluation set up before evaluators were saved, with a setting the form does not show
    When the member saves it
    Then the evaluator created holds that setting

  @integration
  Scenario: The label of a deleted evaluator is not kept
    Given an evaluation on a deploy label whose evaluator was deleted
    When the member picks another evaluator and saves
    Then the evaluation runs that evaluator's latest version

  @integration
  Scenario: An evaluation that runs only when code calls it opens in the form
    Given an evaluation set to run only when code calls it
    When the member opens its edit address
    Then it opens in the form, not as a guardrail
    And it says before a save that saving makes it judge new traces as they arrive

  @integration
  Scenario: A guardrail is said to be edited on its evaluator
    Given a guardrail
    When the member opens its edit address
    Then the screen says it runs where the code calls it and links to its evaluator
    And the form is not offered

  @integration
  Scenario: A guardrail without a saved evaluator is not sent to one
    Given a guardrail that has no saved evaluator
    When the member opens its edit address
    Then the screen says it has none and that one can be given over the REST API
    And it shows no link to an evaluator
