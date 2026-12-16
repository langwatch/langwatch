Feature: Another screen opens Langy on a question
  A module's screen offers an action such as "Create scenario from trace" that
  opens Langy with a question and the thing on screen attached
  (`useAskLangy` from @langwatch/langy-client). Langy itself answers whether the
  reader may be offered it, so every such control shares one gate.

  @integration
  Scenario: A reader with Langy is offered the action
    Given Langy lends the ask and says the reader may ask
    Then the screen offers the action
    And choosing it hands the question and its context to Langy

  @integration
  Scenario: A reader who cannot start a Langy conversation is not offered the action
    Given Langy says the reader may not ask, or nothing lends the ask
    Then the screen does not offer the action

  @integration
  Scenario: With no shell above the screen the action is not offered
    Given a screen rendered without the application's host services
    Then the screen does not offer the action

  @integration
  Scenario: Langy offers the ask only to a reader who can start a conversation
    Given Langy is shown to the reader
    Then the reader may be offered to ask only while they hold langy:create
    And a reader Langy is not shown to is never offered it
