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

  @unit
  Scenario: A suggestion respects its author's view of the correction
    Given a stored correction of the input or output of a trace or a span
    When someone who may not see that value suggests another text for it, or clears it
    Then nothing is written, and the stored correction is unchanged
    And the answer says the suggestion was withheld, without the hidden value

  @unit
  Scenario: A suggestion changes or takes back a corrected value its author may see
    Given a stored correction of the input or output of a trace or a span
    When someone who may see that value suggests another text for it, then clears it
    Then the new text is stored, then the corrected value is removed
    And a hidden value elsewhere in the correction is unchanged

  @unit
  Scenario: A suggestion leaves corrected chat messages partly hidden from its author
    Given a span whose corrected input is chat messages holding a tool message
    When someone who may not see tool calls suggests another input, or clears it
    Then nothing is written, and the stored correction is unchanged

  @unit
  Scenario: A suggestion on a span's input keeps a corrected system prompt
    Given a stored correction of a span's system prompt attribute
    When someone who may not see the system prompt suggests an input for that span
    Then the suggested input is stored, and the system prompt correction is unchanged

  @unit
  Scenario: Suggested text is checked against its author's view
    Given some input or output is hidden from the author of a suggestion
    When the suggested text holds a placeholder
    Then nothing is written
    And the same text from someone who sees all content is stored as typed
    And a suggestion that only its annotation keeps is checked the same way

  @unit
  Scenario: A first suggestion is stored where nothing is corrected yet
    Given a trace whose input or output is hidden from a reviewer and has no correction
    When the reviewer suggests a text for it
    Then the suggestion is stored as the correction

  @unit
  Scenario: A suggestion is stored only over the correction it was checked against
    Given someone else saves the correction after a suggestion was checked and before it is stored
    When the suggestion is checked once more against the correction as it now is
    Then it is stored beside the other change when its author sees the value it changes
    And it is withheld when its author does not
    And when the correction changes again it is reported as not stored, and the correction is unchanged

  @unit
  Scenario: Deleting a correction respects its reader's view of it
    Given a stored correction
    When someone who sees all of it as stored deletes it
    Then it is deleted
    And someone who sees only part of it as stored is refused, naming only the field
    And so is anyone whose view of the project can't be read
    And after a refusal the stored correction is unchanged

  @unit
  Scenario: A correction is deleted only as it was read
    Given someone else saves the correction after a delete was checked and before it is done
    When the delete is done
    Then it is refused as changed meanwhile, and the newer correction is unchanged

  @unit
  Scenario: A system message stored as JSON text is checked like any other
    Given a corrected trace input, or a span's text or raw input, holding a system message as JSON text
    When someone who may not see system messages suggests another text for it, clears it, or deletes the correction
    Then nothing is written, and the stored correction is unchanged
    And someone who sees system messages may change it
    And a text that is not JSON, or holds no system message, may be changed by both
    And a text nested too deeply to check is left as it is

  @unit
  Scenario: A save keeps a stored system message its saver may not see
    Given a stored correction holding a system message in an input, an attribute or a metadata value,
      or a system prompt attribute
    When someone who may not see it saves another change, leaving it out or sending it back as shown
    Then the stored value is kept beside their change
    And a save that changes it is refused, naming only the field, and the stored correction is unchanged
    And on a span they delete, the stored value is kept beside their other attribute changes
    And someone who sees system messages may replace it

  @unit
  Scenario: A first save keeps a captured system message its saver may not see
    Given a trace with no correction, whose attribute or metadata value holds a system message
    When someone who may not see it saves another change, sending that value back as shown
      or leaving that attribute out
    Then the captured value is stored beside their change, and the answer holds no system message
    And a save that changes or clears that value is refused, naming only the field, and nothing is stored
    And a save that corrects no such value is stored as sent
    And someone who sees system messages may change or remove it

  @unit
  Scenario: A later save keeps a captured system message the correction doesn't hold
    Given a stored correction of a span's name, or of another metadata key
    And a captured attribute or metadata value of that trace holding a system message
    When someone who may not see it saves the span's attributes or that value back as shown
    Then the captured value is stored beside their change, as on a first save
    And a save that changes or clears it is refused, and the stored correction is unchanged
    And a message removed by someone who sees it stays removed

  @unit
  Scenario: An edit beside a hidden system message keeps the message
    Given a span whose "app.messages" holds a system message, beside "app.temperature"
    When someone who may not see it changes only "app.temperature", on a first or a later save
    Then the new temperature is stored and the system message is kept
    And a change to "app.messages" itself is refused, and what is stored is unchanged

  @unit
  Scenario: A suggestion is refused while its author's view is not known
    Given a stored correction, and a view of the project that is unresolved or fails to load
    When a suggestion changes or clears the corrected value
    Then nothing is written, and the stored correction is unchanged

  @unit
  Scenario: A correction is saved only over the one it was checked against
    Given someone else saves the correction after a save was checked and before it is stored
    When the save is stored
    Then it is refused as changed meanwhile, and the newer correction is unchanged

  @integration
  Scenario: Of two saves made from one read, only the first is stored
    Given two people read the same correction, or read that there is none yet
    When both save at the same moment
    Then one save is stored
    And the other is refused as changed meanwhile, and the stored one is unchanged

  @unit
  Scenario: A correction that can't be read is replaced only by someone who sees every value
    Given a stored correction this version can't read
    When someone who sees every value saves a correction or a suggestion
    Then it replaces the stored one
    And anyone else is refused, and what is stored is unchanged

  @unit
  Scenario: A correction that can't be read is deleted only by someone who sees every value
    Given a stored correction this version can't read
    When someone who sees every value deletes it
    Then it is deleted
    And anyone else is refused, and what is stored is unchanged
