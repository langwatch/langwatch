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
    And a metadata key the stored correction doesn't name keeps its captured value

  @unit
  Scenario: A save keeps the latest corrected value behind a placeholder
    Given a stored correction of "app.tier"
    When "dave" saves another edit of the span
    Then the stored correction holds the corrected value, or no "app.tier" where it was removed
    And a save leaving out the span, or its params, keeps the stored params
    And where the stored correction holds a placeholder, the captured value is stored,
      also beside another hidden value it holds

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
      or the value there is one the saver may read or is content they may not read,
      such as a system prompt hidden with its content category
    When the saver saves the placeholder at that path
    Then the save is refused with "This change would replace a hidden value in the attributes, so nothing was saved. Ask someone who can see every value on this span to make it."
    And the refusal holds no hidden value, and the stored correction is unchanged

  @unit
  Scenario: A save is refused when a placeholder stands for a value the correction doesn't hold
    Given a span attribute shown as its placeholder, whose value holds captured input or output:
      a long text of it anywhere, a short one as a whole word, also inside JSON text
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
    And where a cost was put back for a saver shown only placeholders for costs, the answer shows the placeholder at its key, flat or nested
    And their next read of the correction, alone or laid over the trace, shows the placeholder too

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

  @unit
  Scenario: A second save keeps every edit sent beside a hidden stored value
    Given a stored correction holding a value the saver is shown as a placeholder, by a rule or as a tool call,
      or a field withheld from them whole
    When the saver edits another attribute, the input or the output of the span, or types over the placeholder
    Then every value they sent is stored, and the stored value stays where they left its placeholder
    And an attribute or metadata value they type over is stored, again each time, never the old one
    And an input or output of the stored correction they are shown as a placeholder refuses the save
      when typed over, as a withheld field does
    And a withheld field they send, or clear, as anything but what they were shown
      refuses the save, naming only the field, and the stored correction is unchanged
    And a withheld field sent as its hidden value refuses exactly as a wrong guess does
    And a field they leave out, or send back as shown, keeps the stored value
    And an attribute they send back as shown keeps its stored value whole, even where the read
      reshaped it, such as a hidden message read as one with no role
    And neither the answer nor a refusal holds the hidden value

  @unit
  Scenario: A stored tool call is kept only with the whole attribute around it
    Given a correction holding a tool call the saver is shown as a placeholder, stored or captured
    When the saver sends back the attribute holding it exactly as shown, and edits another attribute
    Then the tool call is kept, and their edit is stored
    And a change anywhere else in that attribute refuses the save, such as a message's role,
      a part's or a wrapper's type, or the order of its entries
    And the refusal holds no hidden value, and the stored correction is unchanged
    And after any save that is stored, the saver's next read holds no value hidden from them before

  @unit
  Scenario: A save does work in step with the size of the correction
    Given a correction of many spans, a span with many hidden attributes,
      or many hidden attributes beside many short captured texts
    When it is saved, beside a stored correction or as a first one
    Then each span is looked up once, each source is hidden once and a short captured text is
      looked up by word, so the work grows with the size
