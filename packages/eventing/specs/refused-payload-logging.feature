Feature: A refused payload leaves its facts in the log, never its content

  A command, an event or a queued job its schema refuses is logged and dead-lettered. The sender
  chose the values and, in a record, the keys. See specs/observability/ai-error-content.feature.

  @unit
  Scenario: A refused payload is logged by the rule and the path that refused it
    Given a payload whose values and record keys hold what a customer said
    When its schema refuses it
    Then the log holds the path, the rule and our own sentence
    And a key that is not one short word is replaced by its length
    And neither a value nor an unrecognised key is in the log

  @unit
  Scenario: An upcast that throws is logged by the type of its error
    Given a stored payload whose transform throws an error that quotes it
    When the event is read
    Then our own sentence names the upcast and not what the error said
    And the error is kept as the cause
