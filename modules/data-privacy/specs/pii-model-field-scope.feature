Feature: Sending only chosen fields to the PII redaction model

  The Strict level sends every text of a span to the PII redaction model, a
  CPU model priced per character. Much of that text is the customer's own
  prompt, sent again on every span, while the personal data sits in a few
  known JSON fields. A privacy rule can name those fields, so the model reads
  only their values, and can name content categories the model never reads.
  Everything the model does not read keeps the native Essential floor:
  emails, phones, cards, IBANs and the other pattern-based identifiers.

  With no fields and no skipped categories, the Strict pass is unchanged.

  @unit
  Scenario: A Strict rule with no fields sends every text as before
    Given a scope whose resolved Strict policy names no fields and skips no category
    When a process redacts a span
    Then the model receives every string value of the span whole

  @unit
  Scenario: Trace metadata reaches the model with no field rule
    Given a scope whose resolved Strict policy names no fields and skips no category
    When a process redacts a span whose metadata holds an email and a name, as one JSON value and as one attribute per key
    Then the model receives the metadata values
    And the stored metadata holds no email

  @unit
  Scenario: Only the values of the listed fields reach the model
    Given a scope whose resolved Strict policy lists the fields "counterparty" and "user_name"
    When a process redacts a span whose user turn holds a JSON object with those keys and others
    Then the model receives only the values under "counterparty" and "user_name"
    And the system instructions, the other keys and the assistant text are not sent

  @unit
  Scenario: A listed field inside JSON held in a message content string reaches the model
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a chat array whose message content is a JSON string holding "user_name"
    Then the model receives the value under "user_name"
    And the stored chat array is valid JSON whose content string is valid JSON with that value redacted

  @unit
  Scenario: A listed field inside JSON written into prose reaches the model
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a text that holds a JSON object between sentences
    Then the model receives the value under "user_name"
    And the sentences around the object are stored as they were

  @unit
  Scenario: Redacted values are written back in place
    Given a scope whose resolved Strict policy lists fields
    When the model redacts the values it was sent
    Then each value is replaced inside its JSON string
    And every byte outside the replaced values is stored as it was

  @unit
  Scenario: Text outside the listed fields keeps the Essential floor
    Given a scope whose resolved Strict policy lists fields
    When a process redacts a span whose system instructions hold an email address
    Then the email address is replaced by its typed marker
    And the system instructions are not sent to the model

  @unit
  Scenario: A value that is not valid JSON gets only the floor
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a value whose "user_name" sits in the broken part of invalid JSON
    Then nothing from that value is sent to the model

  @unit
  Scenario: A complete JSON object inside broken JSON is still read
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts broken JSON that holds a complete object with "user_name"
    Then the model receives the value under "user_name"
    And every other byte is stored as it was

  @unit
  Scenario: A listed key spelled with JSON escapes reaches the model
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a JSON object whose key spells "user_name" with a unicode escape
    Then the model receives the value under that key

  @unit
  Scenario: A value the field walk cannot finish is sent whole
    Given a scope whose resolved Strict policy lists the field "user_name" and skips no category
    When a process redacts valid JSON nested deeper than the walker follows, or prose with more broken objects than it tries
    Then the model receives the value whole, as with no field rule

  @unit
  Scenario: Scanning a large broken value stays linear in its length
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a large value holding many unclosed JSON objects
    Then the scan stops once failed parses have read a few times the value's length
    And the value is sent whole, or nothing is sent when a category is skipped

  @unit
  Scenario: A listed field inside a JSON-encoded string value reaches the model
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a value that is one JSON string holding a JSON object with "user_name"
    Then the model receives the value under "user_name"
    And the stored value is the same JSON string with that value redacted

  @unit
  Scenario: A listed key holding a number, boolean or null sends nothing
    Given a scope whose resolved Strict policy lists the field "amount"
    When a process redacts a JSON object whose "amount" is a number
    Then nothing is sent to the model

  @unit
  Scenario: A listed key holding an object or array sends every string beneath it
    Given a scope whose resolved Strict policy lists the field "counterparty"
    When a process redacts a JSON object whose "counterparty" is an object with string values
    Then the model receives each of those strings

  @unit
  Scenario: An attribute named for a listed field is sent whole
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a span with the attribute "metadata.user_name"
    Then the model receives that attribute's value

  @unit
  Scenario: A span with no listed field makes no model call
    Given a scope whose resolved Strict policy lists fields
    When a process redacts a span that holds none of them
    Then no model call is made

  @unit
  Scenario: A skipped category never reaches the model
    Given a scope whose resolved Strict policy skips the "system" category
    When a process redacts a span with system instructions and a chat array holding a system message
    Then neither the system instructions nor the system message is sent to the model
    And the user and assistant messages are sent

  @unit
  Scenario: An attribute named for a listed field still leaves out a skipped message
    Given a scope whose resolved Strict policy lists the field "messages" and skips the "system" category
    When a process redacts the attribute "gen_ai.input.messages" holding a system message
    Then the model receives every string of the attribute except the system message

  @unit
  Scenario: A skipped message inside prose or a JSON string never reaches the model
    Given a scope whose resolved Strict policy skips the "system" category and lists no field
    When a process redacts a log body with a system message written into prose, or held in a JSON string
    Then the system message is not sent to the model
    And the prose and the other messages are sent

  @unit
  Scenario: A system message in another message shape never reaches the model
    Given a scope whose resolved Strict policy skips the "system" category
    When a process redacts a LangChain system message (by type, chunk class or dumpd class path), a message with duplicate role keys one of which is "system", or a value that is one JSON-encoded string holding a system message
    Then the system message is not sent to the model
    And the other messages are sent

  @unit
  Scenario: Prose before a skipped message is read first
    Given a scope whose resolved Strict policy skips the "system" category
    When a process redacts prose followed by an object holding a user message and a system message
    Then the prose is the first piece sent, so a span over its limit keeps the head of the text

  @unit
  Scenario: Structured text too deep to walk under a skipped category gets only the floor
    Given a scope whose resolved Strict policy skips the "system" category
    When a process redacts valid JSON nested deeper than the walker follows, whole or inside prose
    Then nothing from that JSON is sent to the model

  @unit
  Scenario: An object with a business role is not a chat message
    Given a scope whose resolved Strict policy lists the field "user_name" and skips the "system" category
    When a process redacts a record whose "role" is "system" but has no message content, or whose "id" is "system", or whose "role" is a list
    Then the model receives the value under "user_name"

  @unit
  Scenario: Log records and metric attributes follow the same fields
    Given a scope whose resolved Strict policy lists the field "user_name"
    When a process redacts a log record whose body holds JSON with "user_name"
    Then the model receives only the value under "user_name"

  @unit
  Scenario: A listed value past the budget keeps its head inside its JSON string
    Given a scope whose resolved Strict policy lists fields and a small character budget
    When a process redacts a log body or a span whose listed values pass that budget
    Then the model receives the values in order, the one at the limit cut to what is left
    And the cut value is stored as its redacted head plus the truncation marker, inside its JSON string

  @unit
  Scenario: The model call is priced on the characters sent
    Given a scope whose resolved Strict policy lists fields
    When a process redacts a span
    Then the model call carries only the listed values, so its price counts only their characters

  @unit
  Scenario: Fields and skipped categories need a level that reaches the model
    Given a privacy rule at the Essential or Off level
    When it lists fields or skipped categories
    Then the rule is refused

  @unit
  Scenario: The nearest rule's fields apply
    Given a project rule that lists fields under an organization rule that lists none
    When the project's policy is resolved
    Then the project rule's fields apply

  @unit
  Scenario: A fold over projects keeps a field rule only when every project has one
    Given several projects with Strict policies
    When their policies are folded into one
    Then the fold keeps the union of the fields only when every project lists fields
    And it skips only the categories every project skips

  @unit
  Scenario: Setting the public PII level to Essential drops the field rule
    Given a Strict rule that lists fields
    When the public API sets the project's level to Essential
    Then the stored rule lists no fields and skips no category

  @integration
  Scenario: A stored field rule reaches ingestion
    Given a Strict privacy rule with fields stored in Postgres for a project
    When a span from that project is redacted
    Then the model receives only the listed values
    And the stored span is valid JSON with those values redacted

  @integration
  Scenario: The rule drawer edits the fields and the skipped categories
    Given the privacy rule drawer at the Strict level
    When the admin adds fields and ticks a category to skip
    Then the rule saved lists those fields and that category
    And the drawer says that text outside the fields only gets pattern-based redaction
    And at the Custom level it says that text outside the fields only gets the fast detection the rule selects

  @integration
  Scenario: Fields left from Strict do not block saving another level
    Given the privacy rule drawer with an invalid field entered at the Strict level
    When the admin switches the level to Essential and saves
    Then the rule saves without fields

  @integration
  Scenario: The drawer stops adding fields at the limit
    Given the privacy rule drawer at the Strict level with 50 distinct field names
    Then the admin cannot add another field
    And the drawer says 50 fields is the most a rule holds
    And a repeated name counts once toward the limit
    And a rule with more than 50 distinct names is not saved

  @integration
  Scenario: A staff model scope write is stored in Postgres, and a refused one stores nothing
    Given an organization rule at the Strict level and a project rule that sets no PII level, stored in Postgres
    When a staff session sets fields on the organization rule, then on the project rule
    Then the organization rule holds the fields beside its exception pattern
    And the project rule is unchanged

  @unit
  Scenario: Staff set the model scope on the rule that sets Strict
    Given an organization rule at the Strict level with an exception pattern
    When a staff session sets the fields "user_name", "user_name" and "counterparty" and skips "system" on the organization rule for a project
    Then the organization rule lists "user_name" and "counterparty" once each and skips "system"
    And it keeps its level and its exception pattern
    And the answer is the project's scope, naming the organization as the tier that sets it

  @unit
  Scenario: The staff read takes the level and its tier from the same stored rules
    Given a project whose policy was resolved and cached at the Essential level
    When a Strict project rule is stored without clearing that cache
    Then the staff read answers the Strict level set at the project tier

  @unit
  Scenario: Staff set the model scope on the project's team rule
    Given an organization rule at the Essential level and a team rule at the Custom level
    When a staff session sets fields on the team rule for a project of that team
    Then the team rule holds the fields beside its other settings
    And the organization rule is unchanged
    And the answer names the team as the tier that sets the level

  @unit
  Scenario: Staff set the model scope on the personal-only rule the read names
    Given a personal project whose Strict level comes from the organization's personal-only rule
    When a staff session reads the project's scope and writes the personal-only organization rule
    Then the read names the organization tier and the personal-only rule
    And only the personal-only rule holds the fields

  @unit
  Scenario: Staff cannot write a rule the project's policy does not read
    Given an organization rule at the Essential level and a personal-only organization rule at Strict
    When a staff session writes the shared rule for a personal project, or the personal-only rule for a shared project
    Then each is refused with "data_privacy_pii_model_scope_needs_strict"
    And no rule changes

  @unit
  Scenario: Staff clear the model scope with empty lists
    Given a project rule at the Strict level that lists fields and skips a category
    When a staff session sets no fields and no skipped category on the project rule
    Then the stored rule lists no fields and skips no category

  @unit
  Scenario: Staff cannot set a model scope on a rule below Strict, or on no rule
    Given a project rule at the Essential level and no team rule
    When a staff session sets fields on the project rule or on the team rule
    Then each is refused with "data_privacy_pii_model_scope_needs_strict"
    And no rule is written or created

  @unit
  Scenario: Staff cannot read or set the model scope of another organization's project
    When a staff session of one organization reads or sets the model scope of another organization's project
    Then it is refused with "project_not_found" and no rule is written

  @unit
  Scenario: Staff cannot set more than 50 distinct field names
    Given an organization rule at the Strict level
    When a staff session sets 51 distinct field names
    Then it is refused with "data_privacy_config_invalid" and the rule is unchanged
    And 50 distinct names with repeats are accepted

  # The model runs its whole pipeline once per text it is sent, so a span's
  # listed values go as one text and repeated values are not sent again.
  # ADR-207 decision 18.

  @unit
  Scenario: A span's listed values reach the model as one text in one call
    Given a scope whose resolved Strict policy lists six fields of a JSON user turn
    When a process redacts a span whose user turn holds those six keys
    Then the model receives one call with one text
    And that text holds each value on a line of its own after its key
    And each value is stored with its typed marker in place, the JSON valid

  @unit
  Scenario: A finding across two packed values masks both
    Given two listed values packed on adjacent lines
    When the model's one finding starts in the first value and ends in the second
    Then each value is masked over its own part of the finding
    And no finding covers the key before a value

  @unit
  Scenario: A packed answer that does not place goes to the fallback
    Given a span's listed values packed as one text
    When the model answers with offsets that do not rebuild its own masked text
    Then the whole batch is cleared by the fallback: the check in the process, or Presidio where an operator went back to it
    And no value is stored unredacted

  @unit
  Scenario: A value the model would read as JSON is not packed
    Given a listed field whose value is JSON with escapes the model would unfold
    When a process redacts the span
    Then that value is sent as a text of its own and the other listed values are packed

  @unit
  Scenario: A listed value answered in the last day is not sent again under the same field
    Given a span whose listed values were all answered in the last day
    When the next span carries the same values under the same fields
    Then the model is not called and the values are masked as before
    And a short value under another field is sent to the model

  @unit
  Scenario: A short listed value is never reused for the same text outside its field
    Given the value "Jordan" answered clean under the field "country"
    When a span carries "Jordan" under the field "first_name"
    Then "Jordan" is sent to the model

  @unit
  Scenario: A short line of a multi-line listed value is never reused
    Given the note "Trip to:\nJordan" answered clean under the field "note"
    When a span carries the note "Contact:\nJordan"
    Then the whole note, "Jordan" included, is sent to the model

  @unit
  Scenario: A value nested under a listed key is labelled by that key
    Given the fields "first_name" and "country"
    When a span carries {"first_name":{"value":"Jordan"}} and {"country":{"value":"Jordan"}}
    Then the two values are labelled "first_name.value" and "country.value"

  @unit
  Scenario: An attribute named for a listed field is labelled with that field
    Given the field "user_name"
    When a span carries the attribute "metadata.user_name"
    Then its whole value is labelled "user_name"

  @unit
  Scenario: A clean answer never replaces a kept name under the same field
    Given a listed value answered with a name under its field
    When the same value is answered clean under the same field
    Then the name is still held for that value under that field

  @integration
  Scenario: A listed value's answer is shared across processes through Redis
    Given one process redacted a span with six listed values over Redis
    When another process redacts a span with the same values under the same fields
    Then the second process makes no model call and stores the same masked values
