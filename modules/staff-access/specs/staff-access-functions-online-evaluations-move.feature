Feature: Online evaluations move ops function
  A staff session checks what the move to LangWatch engines and trace queries does, or did, to
  each online evaluation of the approved organization. The function runs the move as a dry run,
  so it writes nothing. Ids, types, outcomes and reasons only, never a name, a prompt or a stored
  query's text. Monitor answers through its Api. ADR-274, ADR-202.

  @unit
  Scenario: org.online_evaluations_move answers each online evaluation's engine and query outcome
    Given ACME's online evaluations include a moved judge, one already moved and one left with a reason
    When the agent calls "org.online_evaluations_move"
    Then each evaluation carries its engine outcome, its reason when left, and the type, engine and version before and after
    And the evaluator version that evaluation runs, older than the moved one when its deploy label was left behind
    And its query outcome, reason and notes (a moved conversation-level one notes how it judges differently), its level, execution mode and whether it is enabled
    And the move ran as a dry run

  @unit
  Scenario: org.online_evaluations_move lists the projects held for the editor flag
    Given one of ACME's projects is held because the editor flag is off
    When the agent calls "org.online_evaluations_move"
    Then the held project comes back with its reason before its project's evaluations

  @unit
  Scenario: org.online_evaluations_move never answers a free text type, a label name or a query
    Given an evaluation whose check type is free text, whose labels moved and whose query was left
    When the agent calls "org.online_evaluations_move"
    Then the type comes back as "other", the labels as a count and the versions left behind
    And no query text

  @unit
  Scenario: org.online_evaluations_move pages its rows
    Given ACME holds three online evaluations
    When the agent calls "org.online_evaluations_move" with a page of two
    Then two rows come back and the page reads on with a cursor
