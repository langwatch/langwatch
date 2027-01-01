Feature: Gateway memory rows match Prisma timestamp precision

  @unit
  Scenario: A model provider's default timestamps have millisecond precision
    Given a clock with sub-millisecond precision
    When the memory store builds a default model provider row
    Then its creation and update timestamps match the values a Date-backed row can store

  @unit
  Scenario: Virtual-key usage stamps its row update at millisecond precision
    Given a virtual key and a clock with sub-millisecond precision
    When the memory repository records usage
    Then the persisted update timestamp matches the value a Date-backed row can store
