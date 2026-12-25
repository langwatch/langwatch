Feature: The trace views say when their span list was cut

  The raw JSON, prompts, terminal, conversation steps and correction diff views
  read a trace's spans through one span read that stops at 512 spans, so a
  larger trace never loads without limit. That read used to stop with no sign.
  A second read now answers the same spans with the cut, when there is one:
  how many spans it shows and how many the trace holds. The total is a count
  under the same fence, braid conditions and latest-version election as the
  spans, sent only when the read came back full (langwatch/tasks#325). The
  old read stays for one release, so pages open across the upgrade still work.

  @unit
  Scenario: A trace that fits the span read is not marked as cut
    Given a trace holding at most 512 spans
    When the trace views read its spans with the total
    Then every span comes back with a total equal to them
    And no cut is reported, so no view shows a note
    And no count is sent for a trace with fewer spans than the ceiling

  @unit
  Scenario: A trace larger than the span read says how many spans it holds
    Given a trace holding more than 512 spans
    When the trace views read its spans with the total
    Then the first 512 spans come back, earliest first
    And the cut names 512 spans shown of the trace's true total

  @unit
  Scenario: The old span read answers as before for one release
    Given a trace holding more than 512 spans
    When it is read through the old span read
    Then it answers a bare list of the first 512 spans and counts nothing

  @integration
  Scenario: A cut trace's total counts only the spans the reader may see
    Given a braided trace whose owner holds spans the braid's condition drops
    When the trace view counts the trace's spans
    Then the total counts each project's span once and no span the condition dropped
    And it names the owners it counted
    And a read that does not ask for braids counts only the reader's own spans

  @unit
  Scenario: A cut trace's total counting an owner's spans is audited before it is shown
    Given a cut read whose total counts an owner's spans it does not show
    When the read passes the audit door
    Then a braided spans viewed entry naming the owner is written before it returns
    And the total is refused when the entry cannot be written

  @unit
  Scenario: The transcript API says when its spans were cut
    Given a trace whose transcript is built from a cut span read
    When the transcript is read through the API
    Then it carries a truncation field with the spans shown and the trace's total
    And a transcript built from every span carries no truncation field

  @unit
  Scenario: A view listing a cut span list says how many steps it shows
    Given a cut span read shown as a list of steps
    Then the view says "Showing 512 of 4,000 steps."

  @unit
  Scenario: A view built from a cut span list says what it was built from
    Given a cut span read that prompts, terminal or conversation steps are built from
    Then the view says "Built from the first 512 of 4,000 steps."

  @unit
  Scenario: The correction diff says later steps are kept but not shown
    Given a correction on a trace whose span read was cut
    When its span differences are opened
    Then the diff says "Showing 512 of 4,000 steps. Corrections to later steps are kept but not shown here."

  @unit
  Scenario: Saving a correction on a cut trace keeps corrections past the cut
    Given a stored correction of a span the views' read did not return
    When the reviewer corrects another span and saves
    Then the saved correction still holds the stored correction and deletions
