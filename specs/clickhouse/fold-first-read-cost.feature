Feature: A fold's first read of a new record costs a key check
  A fold reads its previous state before it applies an event. For a new evaluation, trace or
  request there is none, and that read is the most frequent one a busy project sends. It asks by
  key alone whether the window holds the record, and reads every column only when it does.

  @unit @integration
  Scenario: A fold's windowed read of a new evaluation asks by key alone
    Given an evaluation with no analytics row
    When the fold reads its previous state inside its read window
    Then one statement asks by key whether the window holds a version
    And no statement reads the row or looks for its latest version

  @unit @integration
  Scenario: A fold's windowed read of a known evaluation starts its dedup at the window
    Given an evaluation whose analytics row lies inside the read window
    When the fold reads its previous state
    Then the latest version is looked for from the window's start, not in every partition
    And a latest version past the window's end still hides the older one inside it

  @unit
  Scenario: A fold's windowed read of a new trace asks by key alone
    Given a trace with no analytics row
    When the fold reads its previous state inside its read window
    Then one statement asks by key whether the window holds a version
    And the search for the latest version, which reads every partition, is not sent
