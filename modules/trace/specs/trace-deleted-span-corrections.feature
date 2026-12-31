Feature: A deleted span keeps its corrections until it is restored

  Deleting a span in a trace correction hides the span, it doesn't throw away
  what was corrected on it. The correction keeps the span's name, type, input,
  output and attributes next to the deletion; while the span is deleted none of
  that shows anywhere, and restoring the span brings all of it back. The one
  exception is the Original view, which still marks a span the correction both
  changes and deletes as changed (specs/traces-v2/trace-edit-mode.feature).

  Background:
    Given a trace with two spans, one of them an LLM span

  @unit
  Scenario: A deleted span keeps its corrections through a save and a restore
    Given a saved correction renames the LLM span and corrects its input, output and an attribute
    When the span is deleted and saved, then restored and saved
    Then the stored correction holds the rename, the input, the output and the attribute again
    And it holds no deletion

  @unit
  Scenario: Deleting and restoring a span in one save keeps its corrections
    Given a saved correction of the LLM span
    When the span is deleted and restored in one editing session and saved
    Then the stored correction holds the same corrections of the span

  @unit
  Scenario: A change typed on a span before deleting it is kept
    When the reviewer corrects a span and then deletes it before saving
    Then the correction to save holds the deletion and the change they typed
    And the bar doesn't count the change while the span is deleted

  @unit
  Scenario: Deleting a span saves even when a change typed on it can't be stored
    Given the reviewer changed an attribute of the LLM span beside one hidden from them
    And the hidden attribute holds captured input, so the change can't be stored
    When they delete the span and save
    Then the deletion is saved without that change
    And a change that can be stored, and the span's stored corrections, are kept
    And stored attributes wholly hidden from the reviewer are kept exactly
    And the same change on a span that isn't deleted is still refused

  @unit
  Scenario: A deleted span saves without an input or output change that can't be stored
    Given the reviewer changed the LLM span's input or output beside a tool result hidden from them
    When they delete the span and save
    Then the deletion is saved without that change, and what was stored for it is kept
    And their other changes to the span are kept
    And the same change on a span that isn't deleted is still refused

  @unit
  Scenario: Deleting a span saves without a change that would show hidden text
    Given a stored correction of the LLM span repeats a corrected output hidden from the reviewer
    And the reviewer typed over that hidden output, which would show them the copy
    When they delete the span and save
    Then the deletion is saved and the span's stored attributes are kept
    And their other changes to the span are kept
    And attribute changes on other deleted spans are kept
    And the same change on a span that isn't deleted is still refused

  @unit
  Scenario: Deleting a span keeps the stored type that hides its corrected output
    Given a stored correction makes the LLM span a tool call and corrects its output
    And the reviewer can't see tool calls, and changed that type or took it off
    When they delete the span and save
    Then the deletion is saved and the span's stored type and output are kept
    And their other changes to the span are kept

  @unit
  Scenario: Nothing of a deleted span's correction shows while it is deleted
    Given a saved correction that corrects the LLM span and deletes it
    When the corrected trace is read
    Then the LLM span is absent and none of its corrected values appear
    And no field of that span reads as edited, in the drawer or on its row

  @integration
  Scenario: A deleted span opens as captured while the correction is being written
    Given a saved correction of the LLM span, and the span deleted
    When a reviewer opens the span while they write the correction
    Then its details show the captured values and can't be typed in
    And restoring the span shows its corrected values again, open to change

  @unit
  Scenario: Restoring the only corrected span leaves the trace uncorrected
    Given a saved correction whose only change is deleting the LLM span
    When the span is restored and saved
    Then the save succeeds and no correction is stored for the trace

  @unit
  Scenario: Restoring the only deleted span never removes someone else's newer correction
    Given a saved correction whose only change is deleting the LLM span
    When someone else saves a correction just before the restore is saved
    Then the restore is refused, saying someone else changed the correction
    And the other person's correction stays stored

  @unit
  Scenario: Two people restoring the only deleted span at once both succeed
    Given a saved correction whose only change is deleting the LLM span
    When someone else restores the span just before the same restore is saved
    Then both saves succeed with the same answer
    And no correction is stored for the trace

  @unit
  Scenario: A save that corrects nothing on an uncorrected trace is still refused
    Given a trace with no correction
    When a correction that changes nothing is saved
    Then the save is refused as invalid and nothing is stored

  @unit
  Scenario: Restoring one of several corrected spans keeps the others
    Given a saved correction that renames the other span and deletes the corrected LLM span
    When the LLM span is restored and saved
    Then the stored correction holds the rename of the other span and the LLM span's corrections

  @unit
  Scenario: A deleted span's kept corrections are hidden as if it weren't deleted
    Given a saved correction of the LLM span's input, output and an attribute hidden from members
    And the span is deleted
    When a viewer who isn't shown one of those values reads the correction or saves it back
    Then the answer hides the same values it hides for the span not deleted

  @unit
  Scenario: A save left empty for the saver keeps what they weren't shown
    Given a saved correction of a value the saver isn't shown, beside a deleted span
    When the saver restores the span and nothing else is left for them to save
    And they send back either what they were shown or nothing at all
    Then the save keeps the correction of the value they weren't shown

  @unit
  Scenario: A correction saved without the deleted span's changes restores it as captured
    Given a stored correction that deletes the LLM span and holds nothing else for it
    When the span is restored and saved
    Then the span reads as captured and no correction is stored for the trace
