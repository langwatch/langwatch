Feature: The PII model's answer for a piece it already checked is reused
  A gateway request carries the whole conversation and its tools on every turn, so most of a
  guardrail check's pieces were checked the turn before. data-privacy keeps the model's answer
  for each piece for one hour in the app's Redis and answers a repeated piece from it instead of
  calling the model again (ADR-213 v3). The key is an HMAC of the project, the settings sent and
  the piece's text under a key derived from the key pepper, so no text is readable at rest. The
  value holds only each finding's entity, offsets and score. A piece whose answer cannot be
  rebuilt from those exactly is not kept, and a failed call keeps nothing.

  @unit
  Scenario: A guardrail check sent again is answered without calling the model
    Given a guardrail check of 8,000 characters the model answered
    When the same check comes again within the hour
    Then it is answered with the same findings and masked text
    And the model is not called for any of its pieces
    And the check is billed as before

  @unit
  Scenario: A longer conversation calls the model only for its new pieces
    Given a guardrail check of a conversation the model answered
    When the next turn adds a message at its end
    Then only the pieces that changed are sent to the model

  @unit
  Scenario: A short check sent again is answered without calling the model
    Given a guardrail check of 600 characters the model answered
    When the same check comes again
    Then the model is not called again and the answer is the same

  @unit
  Scenario: A long span's repeated pieces are not sent again
    Given a span of 20,000 characters the model cleared in pieces
    When the same span is redacted again
    Then the model is not called and the span is cleared the same way

  @unit
  Scenario: An answer is reused only under the same project and settings
    Given a piece the model answered for one project
    When another project, other entities or another threshold checks the same text
    Then the model is called for it

  @unit
  Scenario: The stored answer holds no text
    Given the model found an email address in a piece
    When its answer is kept
    Then the key is a keyed hash and the value holds only the entity, offsets and score

  @unit
  Scenario: An answer that cannot be rebuilt exactly is not kept
    Given the model's masked text for a piece differs from its findings masked in place
    When the piece is answered
    Then its answer is not kept and the next check calls the model for it

  @unit
  Scenario: A failed check keeps nothing
    Given a check whose piece fails twice
    When the same check comes again
    Then every piece is sent to the model

  @unit
  Scenario: Reuse never fails a check
    Given Redis does not answer
    When a check runs
    Then the model is called for every piece and the check is answered

  @unit
  Scenario: A check past its deadline while reading earlier answers fails unbilled
    Given every piece of a check has a kept answer
    When the check's deadline passes while those answers are read
    Then the check fails as a timeout, logged once, and nothing is billed

  @unit
  Scenario: Reuse is skipped while Redis is not connected
    Given the Redis connection is not ready, or too many of its reads and writes are in flight
    When a check runs
    Then no answer is read or written, the model is called, and the pieces count as unavailable

  @integration
  Scenario: Answers are shared across processes through Redis and expire
    Given one process kept a piece's answer in Redis
    When another process reads the same key
    Then it reads the same value, and nothing after the time to live
