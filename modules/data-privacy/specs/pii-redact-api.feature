Feature: A public API redacts PII into numbered placeholders that the caller can restore

  As a developer building an agent
  I want to send texts or chat messages to LangWatch and get them back with every PII value
  replaced by a numbered placeholder, plus the mapping that restores them
  So that my agent never sends a customer's name or email to a model provider, and I can put the
  real values back in its answer and its tool calls

  `POST /api/v1/pii/redact`, project API key with `traces:create`. The PII redaction model finds
  the values; this module places them on the text as sent, numbers them and bills the call as
  Strict trace redaction is billed (ADR-201). Traces stay unnumbered: trace redaction does not
  change. Nothing the request carries is stored or logged. Restoring is client side only.

  Rule: Placeholders are numbered per type, the same value keeps its number

    @unit
    Scenario: Two names and an email are numbered by type in reading order
      Given the text "Alice met Bob, write to alice@acme.com"
      When it is redacted at strict
      Then the text reads "[NAME_1] met [NAME_2], write to [EMAIL_1]"
      And the mapping holds "[NAME_1]" as "Alice", "[NAME_2]" as "Bob" and "[EMAIL_1]" as "alice@acme.com"

    @unit
    Scenario: The same value gets the same placeholder across texts
      Given the texts "Alice called" and "Call Alice back"
      When they are redacted in one request
      Then both texts carry "[NAME_1]" and the mapping holds one name

    @unit
    Scenario: A value is matched after trimming the whitespace around it
      Given a finding that covers " Alice " with spaces around it
      When it is numbered
      Then the placeholder replaces "Alice" and the spaces stay in the text

    @unit
    Scenario: A prior mapping keeps its numbers and new values continue after it
      Given a prior mapping with "[NAME_1]" as "Alice" and "[NAME_3]" as "Carol"
      When "Alice and Dave" is redacted with it
      Then the text reads "[NAME_1] and [NAME_4]"
      And the mapping returned holds the prior entries and "[NAME_4]" as "Dave"

    @unit
    Scenario Outline: Model entities are renamed to short placeholder types
      When the model reports <entity>
      Then the placeholder type is <type>

      Examples:
        | entity         | type    |
        | PERSON         | NAME    |
        | LOCATION       | ADDRESS |
        | STREET_ADDRESS | ADDRESS |
        | EMAIL_ADDRESS  | EMAIL   |
        | PHONE_NUMBER   | PHONE   |
        | CREDIT_CARD    | CARD    |
        | IBAN_CODE      | IBAN    |
        | IP_ADDRESS     | IP      |
        | US_SSN         | US_SSN  |

    @unit
    Scenario: Overlapping findings become one placeholder typed by the higher score
      Given two findings over the same characters with different types
      When they are numbered
      Then one placeholder replaces them, of the higher scoring type

  Rule: Findings are placed on the text exactly as it was sent

    @unit
    Scenario: Offsets in code points are placed on a text with emoji
      Given the text "👋 Alice" and a finding at code points 2 to 7
      When it is placed
      Then the finding covers UTF-16 offsets 3 to 8

    @unit
    Scenario: Whitespace the model trimmed is added back to the offsets
      Given a text that starts with spaces and a newline
      When its findings are placed
      Then each finding covers the value in the text as sent

    @unit
    Scenario: A JSON text whose escapes the model unfolded is placed on the escaped text
      Given a tool call argument "{\"note\":\"line\\nAlice\"}" holding an escaped line break
      When its findings are placed
      Then the finding covers "Alice" in the escaped text

    @unit
    Scenario: An answer that does not read the whole text is refused, never passed through
      Given the model answers skipped, without its masked text, or with no findings and a masked text of another text
      When a request with a name is redacted
      Then it is refused and nothing is billed
      And no text comes back unread

    @unit
    Scenario: Findings that do not rebuild the model's own masked text are refused
      Given findings whose masked text does not match the model's
      When they are placed
      Then the request fails with the non-retryable pii_redaction_unplaceable_answer (502) rather than answer with a value left in

  Rule: Texts or chat messages, never both

    @unit
    Scenario: Chat messages keep their shape and only their strings change
      Given a user message, an assistant tool call with JSON arguments and a tool result
      When they are redacted
      Then roles, ids and tool names come back as sent
      And the message text, the tool call arguments and the tool result are redacted
      And each entity names its message index and the path of the string it was found in

    @unit
    Scenario: A placeholder number past 9 digits is refused
      When a mapping holds [NAME_9007199254740992]
      Then the request is refused as invalid, so every number stays an exact integer

    @unit
    Scenario: A placeholder type that ran out of numbers asks for a new mapping
      Given a mapping that already holds [NAME_999999999]
      When a new name is found
      Then the request is refused with 400 pii_redaction_request_too_large, kind placeholders
      And the message says to start a new mapping

    @unit
    Scenario: JSON tool arguments are redacted value by value
      Given a tool call whose arguments are a JSON object holding a name with quotes in it, a key and a number
      When the message is redacted
      Then each string, key and number of the arguments is redacted on its own, with a path to its member
      And the mapping holds the name as plain text, so it restores after the caller parses the arguments
      And a redacted number comes back as a JSON string
      And every byte that did not change comes back exactly as sent, big integers and duplicate keys included

    @unit
    Scenario: Sending both texts and messages is refused
      When a request carries texts and messages
      Then it is refused as invalid input

    @unit
    Scenario: A request over 100,000 characters is refused before anything is sent
      When a request carries more than 100,000 characters to redact
      Then it is refused with pii_redaction_request_too_large and nothing is billed

    @unit
    Scenario: A long text is cut into pieces and its findings keep their place
      Given a text longer than one model call takes (8,000 characters) with a name past the first piece
      When it is redacted
      Then its pieces go to the model in parallel
      And the name's entity points at its place in the whole text
      And numbering runs over the whole text, so a value in two pieces keeps one placeholder

    @unit
    Scenario: A long text is cut at the safest boundary near the limit
      Given a text over the limit with a line break or a sentence end near it
      When it is cut into pieces
      Then the cut falls after the line break or the sentence end, not inside a name
      And compact JSON with no whitespace is cut after its punctuation, keeping an email whole

  Rule: Only the PII redaction model answers, for paid plans, billed as trace redaction

    There is no fallback to Presidio or any other detector, and no free tier: on Cloud the
    organization needs a paid plan, and the free list that makes trace redaction free does not
    reach this API.

    @unit
    Scenario: A redacted request is billed once on the PII meter
      Given an organization that accepted the model's price
      When a request is redacted
      Then one priced fact is recorded for the characters sent, at the trace redaction rate

    @unit
    Scenario Outline: A project without the model is refused, never sent to Presidio
      Given a project whose routing is <routing>
      When a request is redacted
      Then it is refused with pii_redaction_model_not_available and reason <reason>
      And no detector is called and nothing is billed

      Examples:
        | routing      | reason       |
        | not_enabled  | not_enabled  |
        | not_accepted | not_accepted |
        | not_licensed | not_licensed |

    @unit @integration
    Scenario: An organization on the Free plan is asked to upgrade
      Given a Cloud organization on the Free plan
      When a request is redacted
      Then it is refused with 402 pii_redaction_paid_plan_required, which says to upgrade
      And no detector is called and nothing is billed

    @unit
    Scenario: The free list does not reach the redact API
      Given a Cloud organization on a paid plan and on the model's free list
      When a request is redacted
      Then the call is priced like any other

    @unit
    Scenario: A routing that cannot be read is a retryable error, never Presidio
      Given the feature flag or the plan cannot be read
      When a request is redacted
      Then it fails with pii_redaction_model_unavailable and no detector is called

    @unit
    Scenario: A model failure is a retryable error and nothing is billed
      Given the model times out
      When a request is redacted
      Then it fails with pii_redaction_model_unavailable and nothing is billed

    @integration
    Scenario: The route answers through the REST door with a project key
      Given a project API key with traces:create
      When it posts texts to /api/v1/pii/redact
      Then the answer carries the redacted texts, the mapping and the entities
