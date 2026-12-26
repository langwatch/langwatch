Feature: Redacting values that follow an escape in JSON text
  As a privacy-conscious customer
  I want personal data and credentials found inside JSON text
  So that a line break before a value does not keep it in my traces

  # Message lists and tool arguments reach redaction as JSON text, where a line
  # break is the two characters "\n" and "<" may be "\u003c". The detectors
  # read those as letters beside the value: they missed a phone number after a
  # line break, and took "u003c" as part of an address, which left a lone
  # backslash and broke the JSON. They now match on the decoded text, and each
  # edit covers whole escapes of the text as sent.
  #
  # Bindings: packages/redaction/src/__tests__/jsonEscapes.unit.test.ts,
  # packages/redaction/src/__tests__/phoneSearch.unit.test.ts,
  # packages/redaction/src/__tests__/jsonEscapes.asSent.unit.test.ts and
  # modules/data-privacy/process/src/rules/__tests__/pii-national-id-findings.rules.unit.test.ts

  @unit
  Scenario: Every kind of personal data is redacted after any JSON escape
    When a trace is ingested whose input is JSON text with each supported
      identifier right after each escape a JSON string can hold
    Then each identifier is redacted as it is in the decoded text
    And the stored input is still valid JSON

  @unit
  Scenario: Every kind of credential is redacted after any JSON escape
    When a trace is ingested whose input is JSON text with a credential of each
      built-in rule right after each escape a JSON string can hold
    Then each credential is redacted as it is in the decoded text
    And the stored input is still valid JSON

  @unit
  Scenario: A backslash that is ordinary text does not hide a credential
    When a trace is ingested whose input is JSON text with a credential right
      after a backslash that is part of the text
    Then the credential is redacted, its first letter included
    And so is one in a quoted path that parses as JSON itself

  @unit
  Scenario: Whatever a scan of the text as sent masks stays masked
    When traces are ingested or session reports written whose texts are plain,
      JSON, nested JSON, cut-off JSON or JSON inside prose
    Then every value found without decoding the text is redacted
    And an evaluator that looks for positions reports it

  @unit
  Scenario: A value that decoding would hide is still redacted
    When a trace is ingested, or a session report written, whose text is JSON
      with a phone number before an escaped line break and a date
    Then the phone number is redacted
    And so is a password named on the line after "credentials:"

  @unit
  Scenario: Card numbers in a numbered list are redacted at ingest
    When a trace is ingested whose text is JSON with a card number on each line
      of a numbered list
    Then every card number is redacted

  @unit
  Scenario: A credential found by decoding does not hide a card number
    When a trace is ingested, or a session report written, whose text is JSON
      with "card_number=" and a card number on the line after "credentials:"
    Then no part of the card number is left
    And the stored text is still valid JSON

  @unit
  Scenario: A credential found by decoding takes a whole number
    Given a project on the Strict level
    When a trace is ingested whose text is JSON in which decoding shows a
      credential, or a custom pattern matches, inside a number that a detector finds
    Then no part of that card, phone number, IBAN or social security number is left
    And a number on the next line or in the next column is kept

  @unit
  Scenario: A phone number split over a tab or a line break is masked whole
    Given a project on the Strict level
    When a trace is ingested whose text is JSON with "+31" or "+1", an escaped
      tab or line break, and the rest of a phone number
    Then the country code is redacted with the rest of the number
    And a second number after a tab in the same row is left whole for the
      analysis service

  @unit
  Scenario: A custom pattern that runs to the end of the line hides no other value
    Given a project with a custom secret pattern that matches to the end of a line
    When a trace is ingested with personal data and a credential later on that line
    Then none of them is readable
    And JSON text is still valid JSON

  @unit
  Scenario: A card number is left to an IBAN only when its country has such IBANs
    Given a policy with an exception for an IBAN whose digits hold a card number
    When a trace is ingested whose text is JSON with an escape in it, such as a
      line break, and holds that IBAN in groups
    Then it is kept when its country has IBANs of that length
    And the card number is redacted when the country has none or the length is wrong
    And without an exception all of it is redacted either way
    And in a text without an escape the exception keeps the card number in all of them

  @unit
  Scenario: A credential found by decoding takes a whole IBAN
    Given a project on the Strict level
    When a trace is ingested whose text is JSON in which a credential match ends
      inside an IBAN whose groups are split by escaped tabs
    Then no group of the IBAN is left
    And words that only look like an IBAN are kept

  @unit
  Scenario: Strict redaction keeps the numbers beside a masked value
    Given a project on the Strict level
    When a trace is ingested whose text is JSON with an escaped line break and a
      row that holds an address, a card or a phone number between other numbers
    Then only the address, the card or the phone number is redacted
    And the status code, order number, amount and date beside it are kept

  @unit
  Scenario: A labelled password that runs into the next line is masked with it
    Given a project on the Strict level
    When JSON text holds a password after its label, and the next line starts
      with a key or an email address that has a second value joined to it
    Then the password, the key and the second value are all masked
    And the text after the next space or line break is kept

  @unit
  Scenario: Values in JSON nested inside a JSON string are redacted
    When a trace is ingested whose input holds tool arguments, themselves JSON
      written inside a JSON string, with values after escaped line breaks
    Then each value is redacted
    And both the input and the arguments are still valid JSON

  @unit
  Scenario: An address between escaped angle brackets keeps the brackets
    When a trace is ingested whose input is JSON text naming a person with an
      address between "\u003c" and "\u003e"
    Then only the address is replaced by an address marker
    And the stored input is still valid JSON

  @unit
  Scenario: A number redacted in JSON becomes a quoted marker
    When a trace is ingested whose input is JSON text with a card number written
      as a JSON number
    Then the number is replaced by a quoted card marker
    And the stored input is still valid JSON

  @unit
  Scenario: Cut-off JSON text is still read
    When a trace is ingested whose input is JSON text cut off before its end,
      with a phone number after an escaped line break
    Then the phone number is redacted

  @unit
  Scenario: Text that is not JSON is redacted as before
    When a trace is ingested whose input is plain text, with quotes, file paths
      or backslashes in it
    Then the same values are redacted and the rest of the text is unchanged

  @unit
  Scenario: Reported positions point at the text as sent
    When an evaluator looks for personal data and credentials in JSON text with
      escapes before the values
    Then each reported position covers the value in the text as sent

  @unit
  Scenario: Exceptions and the choice of data types hold in JSON text
    Given a policy with an exception for a value, or one that redacts only some data types
    When JSON text with an escape holds the value whole or in groups
    Then the value stays when the exception names it
    And it is masked only when its data type is chosen

  @unit
  Scenario: Long JSON text is redacted in time that grows with its length
    When a trace is ingested whose input is the largest JSON text redaction
      scans, full of escapes and unclosed quotes
    Then redaction of that value takes time in line with its length

  @unit
  Scenario: Phone numbers are looked up once however often they are read
    When a trace is ingested whose input is one long line of numbers with a
      credential in it
    Then each number is checked against the phone rules at most once
    And the phone numbers found are those the phone library finds

  @unit
  Scenario: A field of many megabytes is scanned for credentials in line with its length
    When a trace is ingested with a field far past the length that is scanned at once
    Then every credential in it is redacted
    And redaction takes time in line with the length of the field

  @unit
  Scenario: Deeply nested quotes do not slow redaction down
    When a trace is ingested whose input holds half a million characters of quotes,
      each opening one level deeper, with credentials after them
    Then redaction takes time in line with the length of the text
    And the credentials are redacted

  @unit
  Scenario: A national ID after an escaped line break is masked when the policy is unreadable
    Given a project whose privacy policy could not be read
    When its trace holds JSON text with a national ID after an escaped line break
    Then the national ID is masked
    And the stored text is still valid JSON

  @unit
  Scenario: A national ID that only the text as sent shows is found
    When JSON text holds a national ID that a decoded slash joins to another number
    Then an evaluator reports the national ID
    And it is masked when the privacy policy is unreadable

  @unit
  Scenario: A value the model masks without reporting it is not shown again
    When the model's masked text hides a value it did not report, and a national
      ID written with escapes is still readable in it
    Then the evaluator reports the national ID and returns no masked text

  # Strict sends text to an analysis service that answers with masked text. The
  # service reads "\u003c" as letters too, so the text is sent with such
  # characters written plainly, which means the same to a JSON reader.
  #
  # Bindings: modules/data-privacy/process/src/services/__tests__/pii-redaction-json-escapes.unit.test.ts

  @unit
  Scenario: Strict redaction reads escaped punctuation in JSON as its character
    Given a project on the Strict level
    When a trace is ingested whose input is JSON text with a name after "\u003c"
    Then the analysis service receives the name after "<"

  @unit
  Scenario: Strict redaction leaves the escapes in a labelled password
    Given a project on the Strict level
    When a trace is ingested whose input is JSON text with a value after
      "password:" or "secret:" that holds "\u0020", "\u0026" or "\u003c"
    Then the analysis service reads the value whole and masks it
    And escaped punctuation outside the value is still read as its character

  @unit
  Scenario: Text with nothing to redact is stored as sent
    Given a project on the Strict level
    When a trace is ingested whose input is JSON text with escaped punctuation
      and the analysis service finds nothing
    Then the stored input is byte-for-byte what was sent

  @unit
  Scenario: A mask that splits an escape does not break the JSON
    Given a project on the Strict level
    When the analysis service masks a value together with the letter of the
      escape before it
    Then the stored input is still valid JSON
    And so are the tool arguments inside it