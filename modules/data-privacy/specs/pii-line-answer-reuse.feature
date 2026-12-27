Feature: Strict redaction sends the PII model only the lines it has not answered in the last day
  An agent sends the same system prompt and tool definitions on every span, as their own
  attributes and inside the message list, where the prompt starts at a different place every
  time. data-privacy reads each text as lines, real or escaped inside JSON, and keeps the model's
  answer for each line of 40 characters or more in the app's Redis for 24 hours (ADR-207 decision
  16). A line with a kept answer is cleared from it; the other lines are sent, neighbours together.
  Billing does not change: a span is priced on all its characters, held lines included.

  @unit
  Scenario: A system prompt repeated at another place in the next span costs no model characters
    Given a span whose message list holds a long system prompt as escaped JSON lines
    When the next span carries the same prompt after a different first message
    Then none of the prompt's lines is sent to the model again
    And only the new message's lines are sent
    And both spans are masked as the model masked their lines and priced on all their characters

  @unit
  Scenario: A text whose every line is held makes no call
    Given a multi-line system prompt the model answered
    When the same prompt comes again in another span
    Then the model is not called, the span's usage line is marked held, and the span is priced
    And the usage line counts no text and no character as sent

  @unit
  Scenario: Only the changed lines of a text are sent, together with their new neighbours
    Given a prompt the model answered
    When one of its lines changes and two new lines are added next to each other
    Then the changed line is sent alone and the two new lines are sent as one run

  @unit
  Scenario: A name found in a new line is masked in the held lines of the same text
    Given a line the model answered with no finding
    When a new line of the same text holds a name that also stands in the held line
    Then the name is masked in both lines

  @unit
  Scenario: A long span sent again in another process is not sent to the model
    Given a span of 20,000 characters the model cleared in split calls
    When another process redacts the same span within a day
    Then the model is not called and the span is cleared the same way

  @unit
  Scenario: Without a store for line answers, escaped JSON is sent whole
    Given line answers cannot be kept, as with no key pepper, no Redis, or no line of 40 characters
    When a text of 8,000 characters or less holds escaped JSON lines
    Then the text is sent whole, as before lines

  @unit
  Scenario: A clean answer never replaces a kept name
    Given a line whose kept answer holds a name
    When the same line is answered clean in a later span
    Then the kept answer still holds the name

  @unit
  Scenario: Short lines are always sent
    Given a line of fewer than 40 characters
    Then its answer is never kept and it is sent every time

  @unit
  Scenario: A line's answer is reused only under the same project and settings
    Given a line the model answered for one project
    When another project or other entities clear the same line
    Then the model is called for it

  @unit
  Scenario: The kept answer holds no text and lives a day
    Given the model answered a line holding an email address
    When its answer is kept
    Then the key is a keyed hash, the value holds only the entity, offsets and score, and it is kept for 24 hours

  @unit
  Scenario: A line answered differently in two places of one batch keeps every finding
    Given a batch holding the same line twice
    When the model finds a name in one place and none in the other
    Then the line's kept answer holds the name, replacing any earlier answer for that line

  @unit
  Scenario: A line the model would read as JSON sends its text as before lines
    Given a text whose only line reads as JSON with escapes
    Then the text is sent whole and keeps the model's own masked text

  @unit
  Scenario: A mask never lands on a redaction marker already in the text
    Given a text holding [PERSON] and <PERSON> markers
    When the model reports the word PERSON as a name
    Then the markers stay as they were and no marker is wrapped in another
    And a wrapped marker the text already held stays wrapped

  @unit
  Scenario: Base64, long hex runs and random tokens are never sent and never masked
    Given a text holding a base64 image, a 64-character hex digest and a name
    Then the model is sent the name's line but neither token
    And both tokens are stored as they were
    And a long identifier made of words is still sent

  @unit
  Scenario: Redis down or slow sends every line to the model
    Given the kept answers cannot be read, or not within 250 ms
    When a span is cleared
    Then every line is sent to the model and the span is answered as without reuse

  @unit
  Scenario: A failed span keeps no line
    Given a span whose call fails
    When the span goes to the local check
    Then no line answer is kept and the next span sends every line

  @integration
  Scenario: Line answers are shared across processes through Redis for a day
    Given one process kept a line's answer in Redis
    When another process clears a text holding that line
    Then it reads the same findings, and the key expires within 24 hours

  @integration
  Scenario: Processes keeping the same line at once keep every finding
    Given three processes keep answers for the same line at the same moment
    And two of them found different names in it, and the third found none
    Then the kept answer holds both names
    And it is stored in the shape the previous release reads
