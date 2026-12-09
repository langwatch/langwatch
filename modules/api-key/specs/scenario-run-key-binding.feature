Feature: A scenario run's key is bound to that run
  A scenario run's child calls LangWatch with a key minted for it. That key belongs to the
  one run it was minted for, and its row records the run and the run's target type, so trace
  reads can tell the run's own traces apart from everyone else's (ADR-228).

  @unit
  Scenario: Two scenario runs by the same person get different keys
    Given a member starts two scenario runs against the same target
    When each run's key is minted
    Then the two runs hold different keys
    And neither holds the key shared by mints that name no run

  @unit
  Scenario: A scenario run's key records the run it was minted for
    Given a scenario run against a connected agent
    When its key is minted
    Then the key's row names that run and the target type "connected"

  @unit
  Scenario: A customer's key never carries a scenario run binding
    Given a key that LangWatch did not mint for itself
    When it is written naming a scenario run
    Then its row names no run
    And a lookup of its run binding answers none
