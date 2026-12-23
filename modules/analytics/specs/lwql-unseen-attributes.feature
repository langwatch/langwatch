Feature: Missing attribute keys that empty a stored statement
  A widget over a metadata key the project stopped sending draws an empty chart with no error.
  Analytics answers which literal keys are missing from the project's recent rows and empty the
  statement's result by that alone, so a caller can say so without running the statement or a
  model. It says nothing on any doubt.

  @unit
  Scenario: A literal key no recent row carries is unseen
    Given a statement whose filter requires, or which shows only, literal keys of the traces and spans views
    When the unseen attributes are asked for
    Then each key missing from every map it is read from is answered
    And a key some recent row carries is not

  @unit
  Scenario: A key a filter requires is unseen when no recent row carries it
    Given a statement whose WHERE or PREWHERE has a condition that no row without the key can meet
    And the filter is on the outermost SELECT or on a SELECT that is its only source
    When the unseen attributes are asked for
    Then the key is answered, and one of the filter's other keys that some row carries is not

  @unit
  Scenario: A key behind all a statement shows is unseen when no recent row carries it
    Given a statement whose every output, less its times, can only be zero, blank or null without its key
    When the unseen attributes are asked for
    Then the keys are answered when no row carries any of them

  @unit
  Scenario: A key whose absence empties nothing is not answered
    Given a statement that only excludes a key, falls back from it, or shows it beside another output
    Or one that reads it in an OR, a NOT, a HAVING, a join, a CTE or a UNION
    Or one whose condition on the key some parameter value can meet or switch off
    When the unseen attributes are asked for
    Then none is answered, though no row carries the key

  @unit
  Scenario: A statement that cannot be traced for certain answers nothing
    Given a statement with a computed or parameterised key, the map used whole, a join, a rebound name or no parse
    When the unseen attributes are asked for
    Then none is answered and no row is read

  @unit
  Scenario: A project with no recent rows has no unseen key
    Given a project with no row since the instant
    When the unseen attributes are asked for
    Then none is answered

  @unit
  Scenario: A read past its cap has no unseen key
    Given a project whose rows are more than one capped read may scan
    When the carried keys are read
    Then the read answers nothing rather than a partial list
