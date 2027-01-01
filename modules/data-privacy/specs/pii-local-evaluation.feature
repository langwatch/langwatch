Feature: Checking an evaluator's text inside the process
  As a project nobody pays the PII redaction model for
  I want my PII evaluators and guardrails to keep running
  So that a check is never skipped, and one that cannot look for something says so

  # DataPrivacyApi.evaluatePiiLocally, for the module that runs evaluators and guardrails. Names and places are found as in
  # pii-local-names.feature, every other entity by its pattern.

  @unit
  Scenario: A text is answered with its findings and charged to nobody
    Given a project whose organization has no payer for the PII redaction model
    When an evaluator's text is checked in the process
    Then every asked name, place and identifier is a finding with its entity and its range in code points
    And the text comes back with each finding masked as the model masks it
    And no model and no Presidio is called, and no priced fact is recorded

  @unit
  Scenario: Only the asked entities are answered
    Given a text with a name and an email address
    When only email addresses are asked for, in small letters
    Then the email address is the only finding

  @unit
  Scenario: An identifier written with an escape is a finding
    Given a passport number with one letter written as a JSON escape
    When the text is checked
    Then the number is a finding, with its range in the text as it was sent

  @unit
  Scenario: A name inside an identifier is one finding
    Given an email address that holds a person's name
    When names and email addresses are asked for
    Then the email address is the only finding

  # A guardrail blocks the whole message for one wrong name, so a capital letter is not enough
  # here. Trace redaction, which hides only the word, keeps the lower bar.
  @unit
  Scenario: An ordinary word with a capital is no finding
    Given a question with a setting, a heading word or a German noun written with a capital
    When the text is checked
    Then the word is no finding, whatever stands before it
    And a listed place, a street with its number and a name after "my name is" still are

  @unit
  Scenario: An entity the check cannot find is named in the answer
    Given an asked entity this check knows nothing of
    When the text is checked
    Then the answer names it as not looked for
    And every entity of the Strict level is looked for

  @unit
  Scenario: Names in a script the lists do not hold are named as not looked for
    Given a text with words in Hebrew, Japanese, Korean or Thai
    When names, places and email addresses are asked for
    Then the answer names names and places as not looked for, and not email addresses
    And a text in a script the lists hold names neither

  @unit
  Scenario: A full name of two everyday words is a finding
    Given "Mark Young called about his bill"
    When names are asked for
    Then the full name is a finding, as it is a common first name before a common surname

  @unit
  Scenario: A text over the model's own limit is refused
    Given a text of more than 1,000,000 characters
    When it is checked in the process
    Then it is refused as too long, as the model's check refuses it

  @unit
  Scenario: A long text is read to its end in slices
    Given a text longer than one slice, with a name in each of its lines
    When it is checked
    Then every name is found, and other work gets a turn between slices
