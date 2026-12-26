Feature: Old online evaluation drawer addresses land on the online evaluation pages
  As a LangWatch user with a saved link to an online evaluation
  I want the link to keep working once the pages replace the drawer
  So that a link in an email, a chat or a bookmark is never dead

  The drawer opened from ?drawer.open=onlineEvaluation, on any page of a project. With
  release_online_evaluations_editor on, that address goes to the page that took its place. Without
  the flag the drawer opens as before.

  @integration
  Scenario: A drawer address of one evaluation lands on its page
    Given release_online_evaluations_editor is on
    When a member opens an address naming the online evaluation drawer and an evaluation
    Then the evaluation's page replaces that address, and no drawer opens

  @integration
  Scenario: A drawer address of a new evaluation lands on the templates
    Given release_online_evaluations_editor is on
    When a member opens an address naming the online evaluation drawer and no evaluation
    Then the templates page replaces that address, and no drawer opens

  @integration
  Scenario: Without the flag the drawer opens
    Given release_online_evaluations_editor is off
    When a member opens an address naming the online evaluation drawer
    Then the drawer opens and the address stays

  @integration
  Scenario: Nothing opens until the flag has answered
    Given release_online_evaluations_editor has not answered yet
    When a member opens an address naming the online evaluation drawer
    Then neither the drawer nor another page opens
