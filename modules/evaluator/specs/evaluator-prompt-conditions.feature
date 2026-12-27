Feature: Which saved judges hold tags in their prompt
  Staff ask how many saved judges a change to conditions in prompts would reach.
  One form is a condition: an if on one name, with an optional else, closed by an
  endif. Every other tag is another form, and the text itself is never answered.

  @unit
  Scenario: The tags of a prompt are counted by form
    Given prompts with conditions, nested conditions, conditions nothing closes and other tags
    When the tags are counted
    Then a closed condition, an unclosed one and any other form are counted apart
    And a block of another form counts once with everything it encloses

  @unit
  Scenario: A long prompt of tags that nothing closes is counted quickly
    Given a prompt with 100,000 tags that nothing closes
    When the tags are counted
    Then the count takes less than two seconds

  @integration
  Scenario: Saved judges with tags are found across every project, by version
    Given judges in two projects with tags in their prompt, their messages, an older version or nowhere
    And an archived judge with tags, and a check of another type with tags in its settings
    When staff ask which judges hold tags
    Then each judge with tags is answered with its latest version's counts and its older versions per form
    And the judge without tags and the check of another type are left out

  @integration
  Scenario: Saved judges with tags are read from one evaluator on, up to a limit
    Given three judges with tags
    When staff ask for the judges after the first one, with and without a limit of one
    Then the other two are answered in order, and only one judge with the limit
