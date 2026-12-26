Feature: The logged-error-is-the-object lint rule
  A log line keeps customer text out only when it is given the error itself: the
  logger then keeps the type, code and position and withholds the rest. An error's
  message put into the line as a string reaches the log store unchanged.

  Background:
    Given a workspace whose agent feature is at strict layout version 0

  @unit
  Scenario: An error's message in a log field is refused
    Given log calls whose fields hold `error.message`, `error.stack`, `String(error)`, an entry of `result.errors` and the usual instanceof choice between them
    And one of them is made through a `diagnostics` sink in front of the logger
    When the logged-error-is-the-object rule runs over them
    Then it reports errorText on each field

  @unit
  Scenario: A constant that holds the error's message is refused
    Given log calls whose field, or whose whole object of fields, is a constant made from `error.message` or taken apart from the error
    When the logged-error-is-the-object rule runs over them
    Then it reports errorText on each

  @unit
  Scenario: A helper that returns the error's message is refused
    Given log calls whose fields call a function of the same file
    And some of those functions return the error's message, one its name and one its redacted text
    When the logged-error-is-the-object rule runs over them
    Then it reports errorText on each field that holds the message

  @unit
  Scenario: An error's message bound to a child logger is refused
    Given a `child` and a `setBindings` call whose fields hold an error's message
    When the logged-error-is-the-object rule runs over them
    Then it reports errorText on each field

  @unit
  Scenario: A caught value under any name is refused
    Given a catch block that binds `problem` and logs its message
    When the logged-error-is-the-object rule runs over it
    Then it reports errorText on that field

  @unit
  Scenario: An error's message in the log sentence is refused
    Given log sentences that hold an error or its message, whole or shortened
    When the logged-error-is-the-object rule runs over them
    Then it reports errorText on each sentence

  @unit
  Scenario: The error itself is allowed
    Given log calls that pass `error`, its name, its code, the length of its message or whether it equals another
    When the logged-error-is-the-object rule runs over them
    Then it reports nothing

  @unit
  Scenario: The sentence of an error built on the spot is allowed
    Given a constant made with `new` a line above, whose message is logged or read by a helper
    When the logged-error-is-the-object rule runs over it
    Then it reports nothing

  @unit
  Scenario: An error's message on a span is refused
    Given span attributes, span events and a span's status that hold an error's message, and one that holds its name
    When the logged-error-is-the-object rule runs over them
    Then it reports spanErrorText on each that holds the message
    And not on a status that holds the message of the error a `recordException` in the same function puts on that span

  @unit
  Scenario: Input or an answer as it arrived is refused in a log line
    Given log calls whose fields hold `raw`, `rawBody` or `upstreamMessage`, and one that holds a length
    When the logged-error-is-the-object rule runs over them
    Then it reports unreadText on each field that holds the text

  @unit
  Scenario: A message outside a log call is not governed
    Given an error's message returned to a caller, and one passed to a `dialog`
    When the logged-error-is-the-object rule runs over them
    Then it reports nothing

  @unit
  Scenario: Tests and published SDKs are not governed
    Given a test file and an SDK file that log an error's message
    When the logged-error-is-the-object rule runs over them
    Then it reports nothing
