Feature: Saving a trace correction can't overwrite a value with its placeholder

  A reader may be shown a placeholder in place of a value: "[REDACTED]", or
  "[REDACTED] (visible to <audience>)". A correction they save keeps the value the
  placeholder stands for, at the same span and path, for everyone who may read it.

  Background:
    Given a span whose captured "app.tier" is "gold" and whose captured "gen_ai.usage.cost" is 0.5
    And "dave" is shown a placeholder for "app.tier"

  @unit
  Scenario: A save keeps a value shown as a placeholder
    When "dave" saves a correction to another attribute of the span, then a second one
    Then the stored correction holds "gold" for "app.tier"
    And each value he typed is stored as he typed it

  @unit
  Scenario: A save keeps the latest corrected value behind a placeholder
    Given a stored correction of "app.tier"
    When "dave" saves another edit of the span
    Then the stored correction holds the corrected value, or no "app.tier" where it was removed
    And a save leaving out the span, or its params, keeps the stored params
    And where the stored correction holds a placeholder, the captured value is stored

  @unit
  Scenario: A save holding a placeholder for a cost keeps the cost
    When a correction is saved with "[REDACTED]" as the whole value of "gen_ai.usage.cost"
    Then the stored correction holds the stored corrected cost, else the captured 0.5
    And a cost saved as a number, an empty text or removed is stored as typed

  @unit
  Scenario: A value that is the placeholder text itself is kept
    Given a span whose captured "app.note" is "[REDACTED]"
    When a correction is saved with "[REDACTED]" at "app.note"
    Then the stored correction holds "[REDACTED]" at "app.note"

  @unit
  Scenario: A placeholder with no value to put back refuses the save
    Given no value is known at the placeholder's path, a list there changed length,
      or the value there is one the saver may read or is content they may not read
    When the saver saves the placeholder at that path
    Then the save is refused with "This change would replace a value with its placeholder, so nothing was saved. Ask someone who can see every value on this span to make it."
    And the refusal holds no hidden value, and the stored correction is unchanged

  @unit
  Scenario: A save is refused when a placeholder stands for a value the correction doesn't hold
    Given a span attribute shown as its placeholder, whose value is captured input or output
    And the stored correction doesn't hold that value
    When the span's params are saved with the placeholder left as it is
    Then the save is refused with the same wording, and the stored correction is unchanged

  @unit
  Scenario: A placeholder is kept when the correction already holds the value
    Given a stored correction holding the value of a span attribute shown as its placeholder
    When another edit is saved, with the placeholder left as it is or the span's params not sent
    Then the stored value is kept and the answer shows the placeholder

  @unit
  Scenario: A placeholder a stored correction already holds is kept
    Given a stored correction holding a placeholder at a path
    When a reader saves another edit of the span, sending that placeholder back unchanged
    Then the save is stored, with the placeholder kept at that path

  @unit
  Scenario: A placeholder anywhere else is kept as typed
    When "dave" types over the placeholder, removes the entry, or writes the placeholder inside a longer text
    Then the stored correction holds what he typed, and no hidden value anywhere else

  @unit
  Scenario: The saver reads only the placeholder of a value they saved over
    When "dave" saves a correction of the span
    Then the answer to his save and his next read show only the placeholder
    And where a cost was put back for a saver shown only placeholders for costs, the answer shows the placeholder

  @unit
  Scenario: A save without placeholders is stored as sent
    Given a reader who may read everything, or one shown placeholders for content
    When they save a correction holding no placeholder
    Then the stored correction is the one they sent, with anything withheld from them kept

  @unit
  Scenario: A save beside a tool call's placeholder keeps the tool call or is refused
    Given a reader who may read input and output but not tool calls
    When they save a correction of the trace or a span holding a tool call's placeholder, whole or inside a text
    Then the save is refused with the same wording, and the stored correction is unchanged
    And the refusal holds no tool call text
    And a correction typed over every placeholder is stored as sent, its answer holding no tool call text
