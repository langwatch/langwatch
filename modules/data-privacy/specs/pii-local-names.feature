Feature: Finding names and places inside the process
  As a team whose traces the PII redaction model does not read
  I want names and places hidden without another service
  So that Strict works on every deployment and ordinary words stay readable

  # Word lists say how often a word is a first name, a surname, a place or an ordinary word. A
  # table of weights adds up what surrounds each word: "my name is", a title, a field called city,
  # the word before and after. Where the lists come from: ../process/WORD-LISTS-NOTICE.md.

  @unit
  Scenario: Names and places in a sentence are hidden
    Given a sentence with a person's name and a city
    When the process looks for names and places
    Then the whole name is found as a person and the city as a place
    And this holds for English, German, French, Russian and Hindi

  @unit
  Scenario: A name in small letters is found after words that announce it
    Given the text "my name is" followed by a name in small letters whose words are rarely anything else
    When the process looks for names and places
    Then the name is found
    And many other names in small letters are missed

  @unit
  Scenario: Ordinary words with a capital stay readable
    Given text with weekdays, products, headings, field names or a stack trace, and no name
    When the process looks for names and places
    Then nothing is found

  @unit
  Scenario: The values of a JSON object are checked and its keys are kept
    Given a JSON object with a name and a city among its values
    When the process looks for names and places
    Then those two values are found, and no key or status is

  @unit
  Scenario: A Chinese name is found after words that announce it or before a title
    Given a Chinese sentence that says "my name is", and one with a surname before a title
    When the process looks for names and places
    Then both names are found
    And a name with neither around it can be missed

  # These scripts have no capitals, and the lists do not cover them.
  @unit
  Scenario: Names in Japanese, Korean and Thai are not looked for
    Given a sentence with a name in Japanese, Korean or Thai
    When the process looks for names and places
    Then nothing is found

  @unit
  Scenario: Every finding covers the text it was read from
    Given a long text with the same name in many places
    When the process looks for names and places
    Then each finding starts and ends on the name, in order, and none overlaps another
