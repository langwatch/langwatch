Feature: Model picker search stays clear of its rows
  As someone picking a model from a long list
  I want the search field to stay readable while I scroll
  So that no row shows through or behind it

  # Only the rows scroll, below the search; the search never scrolls with them.

  @integration
  Scenario: A scrolled Default models picker keeps its rows below the search
    Given the Default models picker is open with more rows than fit
    When I scroll the rows
    Then no row is drawn over or above the search field
    And the search field is what sits under its own area

  @integration
  Scenario: A scrolled evaluator model picker keeps its rows below the search
    Given the evaluator model picker is open with more rows than fit
    When I scroll the rows
    Then no row is drawn over or above the search field
    And the search field is what sits under its own area

  @integration
  Scenario: Enter after a search picks the first match, not the entry that clears the field
    Given a model picker with a "Not configured" entry above its models is open
    When I type part of a model's name in the search and press Enter
    Then that model is picked
    And the "Not configured" entry is not what Enter chooses

  @integration
  Scenario: Enter after a search that only matches a "Coming soon" model picks nothing
    Given a model picker whose only match for the search is a model that cannot be picked yet
    When I type part of that model's name and press Enter
    Then nothing is picked
