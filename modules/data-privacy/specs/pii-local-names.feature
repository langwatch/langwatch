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
    And a key that is itself a name, accents or not, is kept, in Hindi and Chinese too

  @unit
  Scenario: Identifiers are kept
    Given model ids, setting keys, tool names, package names, hosts, paths and enum values, as a trace holds them
    When the process looks for names and places
    Then none of them is taken for a name or a place
    And a name in the message beside them is still found

  @unit
  Scenario: A full name inside a file name, a path or an address is found
    Given a first name and a surname beside each other inside a file name, a path, a personnel number or a street
    When the process looks for names and places
    Then the full name is found
    And a single name inside an identifier can stay

  @unit
  Scenario: A name before a full stop with no space after it is found
    Given "I met Julia Brandt.She was late"
    When the process looks for names and places
    Then the full name is found, and the next word is not
    And the parts of a dotted name in code are not

  @unit
  Scenario: A name ends where its sentence ends
    Given a name or a city at the end of a sentence, and another sentence after it
    When the process looks for names and places
    Then the finding stops before the full stop, the exclamation mark, the question mark or the line break
    And this holds with no space after the mark, while an email address or a web address is not split
    And an everyday word that starts the next sentence stays readable, in English, German, Spanish, French and Italian
    And a name that starts the next sentence is a finding of its own
    And a name with an initial, a title or a short form such as "St." in it is one finding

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

  # A text is somebody else's input, so none may hold up the process that reads it.
  @unit
  Scenario: One mark or word repeated for a whole text is read as fast as any text
    Given a long text of nothing but backslashes, quotes, one capital letter or one month
    When the process looks for names and places
    Then it takes no more than a few times as long as a normal text of that length

  @unit
  Scenario: A batch of many texts leaves the event loop its turns
    Given a batch of short texts, 200,000 characters together
    When the process checks the batch
    Then the event loop gets a turn at least every 50,000 characters
    And two texts just under that size do not share a turn

  @unit
  Scenario: A name at the end of a slice of a long text is found whole
    Given a text over 50,000 characters with a full name across that limit
    When the process checks the text
    Then the whole name is hidden, with or without a space or a full stop to cut at

  @unit
  Scenario: Every finding covers the text it was read from
    Given a long text with the same name in many places
    When the process looks for names and places
    Then each finding starts and ends on the name, in order, and none overlaps another
    And two streets with one house number between them are one finding
