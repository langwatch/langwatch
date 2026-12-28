Feature: Old online evaluation drawer addresses land on the online evaluation pages
  As a LangWatch user with a saved link to an online evaluation
  I want the link to keep working
  So that a link in an email, a chat or a bookmark is never dead

  The drawer opened from ?drawer.open=onlineEvaluation, on any page of a project,
  goes to the page that took its place.

  @integration
  Scenario: A drawer address of one evaluation lands on its page
    When a member opens an address naming the online evaluation drawer and an evaluation
    Then the evaluation's page replaces that address, and no drawer opens

  @integration
  Scenario: A drawer address of a new evaluation lands on the templates
    When a member opens an address naming the online evaluation drawer and no evaluation
    Then the templates page replaces that address, and no drawer opens
