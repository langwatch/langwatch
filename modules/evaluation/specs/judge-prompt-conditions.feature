Feature: A judge's prompt can hold a section only when its variable has a value
  An evaluator that grades with a reference answer on some rows and without one on others needs
  one prompt for both. A judge's prompt may hold {% if name %}...{% else %}...{% endif %}: the first
  side is sent when the run has a value of that name, the other side when it does not. The else is
  optional, and a condition may sit inside another. No other tag is read: a filter, a loop, a
  comparison or an elsif stays the plain text it always was, with what it encloses.

  Conditions are settled before a judge is asked, whatever model answers it. The judges of the
  retired evaluators use them for a text that may be missing (retired-evaluators.feature).

  # --- What a run is asked ---

  @unit
  Scenario: The side a run takes follows whether its variable has a value
    Given a prompt with {% if expected_output %}, {% else %} and {% endif %}
    When a run has an expected_output
    Then the judge reads the first side
    When a run has none, a blank one, an empty list or a null that a trace mapping wrote as text
    Then the judge reads the other side
    And 0 and false count as values

  @unit
  Scenario: A condition is settled on every value the judge is given
    Given a prompt with {% if policy %} Follow {{policy}}. {% endif %}
    When a call sends a policy, a variable no evaluator declares, to an LLM judge
    Then the judge is asked to follow that policy
    And a condition in one of the judge's messages is settled the same way
    But a judge that is never given that variable is asked without the section

  @unit
  Scenario: A conversation without a turn is no value
    Given a prompt with {% if conversation %} and {% else %}
    When a call has no conversation, which it carries as an empty list
    Then the judge reads the other side
    When the conversation has a turn with text
    Then the judge reads the first side

  @unit
  Scenario: A file counts as a value only for the field it is sent with
    Given a trace whose input is an image, with text beside it
    When a run's input is blank and is not that captured text
    Then {% if input %} takes the other side, as the image is not sent with it
    And an output that is only a file has a value

  @unit
  Scenario: A condition inside another is settled too
    Given a prompt with a condition inside a side of another
    When it is settled
    Then the inner one is kept only with the side that holds it

  @unit
  Scenario: Any other tag stays the text it was
    Given a saved prompt with a loop, a comparison, an elsif, an unless or a trimmed tag
    When a run is judged
    Then the prompt is sent as it was saved, with everything those tags enclose

  @unit
  Scenario: Tags inside a raw or a comment block close nothing
    Given a condition that holds a raw block with {% endif %} in it
    When a run is judged
    Then the condition ends at its own {% endif %}, after the block
    And the block is sent or left out whole, with its tags

  @unit
  Scenario: A condition's tag written over several lines is another form
    Given a prompt with a line break inside the if or the endif of a condition
    When a run is judged
    Then the whole block is sent as it was saved

  @unit
  Scenario: A long prompt of open or nested conditions is read in one pass
    Given a prompt with thousands of conditions, one inside the other or none of them closed
    When its variables, its conditions and the text for a run are read
    Then each is read as quickly as for any other prompt of its length

  @unit
  Scenario: Content that only the side left out names is not sent
    Given a prompt that names {{output}} only in the side a run does not take
    When the run is judged
    Then the output is not added as a section of its own

  # --- What a prompt needs ---

  @unit
  Scenario: A variable a condition can do without is not missing
    Given a prompt that names {{expected_output}} only inside {% if expected_output %}
    When the query, the call or the dataset gives no expected_output
    Then the run is judged and nothing is reported as missing

  @unit
  Scenario: A variable the side taken reads is still required
    Given a prompt whose other side names {{output}}
    When neither expected_output nor output is given
    Then the output is reported as missing and no judge is called

  @unit
  Scenario: A gateway guardrail may leave out a variable a condition can do without
    Given a decision model whose prompt names topic only inside {% if topic %}
    When the variables of a guardrail running it are listed
    Then topic is optional and every other name in the prompt is required

  @unit
  Scenario: A guardrail made on a monitor runs a prompt whose condition can do without a variable
    Given a guardrail made on a monitor that gives a decision model the input and the output
    When its prompt names topic only inside {% if topic %}
    Then the guardrail still runs
    But it cannot run a prompt that needs a name the monitor does not give
