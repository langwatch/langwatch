Feature: Redacting personal data from traces
  As a privacy-conscious customer
  I want personal data such as emails, phone numbers, and card numbers scrubbed
  from my traces
  So that I am not storing my end-users' personal information

  # PII redaction has four levels. "Essential" (the default) catches the common
  # pattern-based identifiers - emails, phone numbers, credit cards, IP
  # addresses, national IDs (including the Brazilian CPF) - and runs natively in
  # the ingestion pipeline with no external call, so it is fast and cheap.
  # "Strict" additionally catches names and locations: the PII redaction model
  # for organizations on it, a check in the process for everyone else
  # (modules/data-privacy/specs/pii-local-names.feature). "Custom" lets a team pick
  # exactly which identifiers to redact: the pattern-based ones run natively, and
  # names and locations are looked for only when selected. "Disabled"
  # turns it off. Like secrets, detected PII is replaced with a redaction
  # placeholder, and the level is part of the same scoped privacy policy so it
  # inherits org -> department -> team -> project.

  Background:
    Given an organization "acme" with a project "web-app"

  @integration
  Scenario: Essential PII is redacted natively without calling the analysis service
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input contains an email address and a phone number
    Then the stored input has the email and phone number redacted
    And the analysis service was not called

  @integration
  Scenario: Essential level leaves names untouched
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input contains a person's name
    Then the stored input still contains the name

  # "The analysis service" is the PII redaction model where the organization is routed to it, or
  # Presidio where an operator went back to it. Every other trace is checked in the process.
  @integration
  Scenario: Strict level redacts names using the analysis service
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested whose input contains a person's name
    Then the stored input has the name redacted
    And the analysis service was called

  # Strict stores what the analysis service redacts, and that service reads
  # capitals as evidence of a name. How a name in capitals is still found:
  # specs/evaluators/langevals-presidio-allcaps-person-names.feature

  # Strict layers names and locations on top of the essential entities. If the
  # analysis service is unreachable outside production, or not set up at all,
  # strict must not leave everything exposed: the native essential pass still
  # scrubs emails, cards, and the other pattern-based identifiers. Where the
  # model does not take the trace, a check in the process masks the names and
  # places it finds.
  @integration
  Scenario: Strict falls back to the native essential floor when the analysis service is unavailable
    Given the resolved PII level for "web-app" is strict
    And no analysis service is set up
    When a trace is ingested whose input contains an email address and a person's name
    Then the stored input has the email address redacted
    And the names the process finds on its own are redacted

  # Falling back silently would let names slip through with no sign that strict
  # redaction did not fully run, so a reader assumes the trace is fully scrubbed
  # when it is not. When strict cannot reach the analysis service the trace is
  # marked: the view tells the reader that name and location redaction did not
  # run, so the gap is visible rather than silent.
  @integration
  Scenario: An incomplete strict redaction is marked on the trace
    Given the resolved PII level for "web-app" is strict
    And the analysis service is unavailable
    When a trace is ingested whose input contains a person's name
    Then the trace is marked that strict PII redaction did not complete
    And the marker explains that names and locations may not be redacted

  @integration
  Scenario: Disabling PII keeps personal data
    Given a rule on "web-app" that disables PII redaction
    When a trace is ingested whose input contains an email address
    Then the stored input still contains the email address

  @integration
  Scenario: A credit card number is validated before being redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input contains a valid card number and a random 16-digit order id
    Then the stored input has the card number redacted
    And the order id is left intact

  # A text over 250,000 characters is read in slices that overlap, so a long list of numbers
  # never holds the server for the whole text. Strict runs this pass first as well, whatever
  # the analysis service takes.
  @unit
  Scenario: A long text is redacted as a short one is
    Given the resolved PII level for "web-app" is essential or custom
    When a trace is ingested whose input is longer than 250,000 characters, as plain text or JSON
    Then the personal data at its start, in its middle and at its end is redacted
    And the marker count is the number of values

  @unit
  Scenario: A value on the cut between two slices of a long text is redacted whole
    Given a long text with an identifier that starts before a cut and ends after it
    When the text is redacted
    Then the identifier has one marker, wherever in it the cut falls
    And a word before the cut that says what a number is still counts

  @unit
  Scenario: An exception keeps its values in every slice of a long text
    Given an exception for one email address
    When a long text holding that address and others is redacted
    Then the excepted address stays in every slice and the others are redacted

  @unit
  Scenario: A long text gives other work a turn between its slices
    Given a server that redacts a text longer than 250,000 characters
    When other work is waiting
    Then the other work runs before the whole text is redacted
    And the result is the same as without a pause

  @unit
  Scenario: A long Strict text gets the native pass before the analysis service
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested whose input is longer than 250,000 characters
    Then the analysis service receives the text with its pattern-based identifiers masked
    And they stay masked in the stored input when the service is unavailable

  # The Brazilian CPF (individual taxpayer registry) is a native essential
  # identifier, validated by its two check digits so a random eleven-digit number
  # is not mistaken for one. Because the strict level runs the native floor too,
  # CPF is covered at essential, strict, and custom alike.
  @integration
  Scenario: A Brazilian CPF is redacted at the essential level
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input contains a valid CPF and an eleven-digit number with bad check digits
    Then the stored input has the CPF redacted
    And the invalid number is left intact

  # An Indian Aadhaar number is twelve digits, the first 2 to 9, the last a Verhoeff
  # check digit. Printed in 4-4-4 groups it is redacted on the check digit alone; a
  # bare twelve-digit run, or any number near the word "Aadhaar", needs that word.
  @unit
  Scenario: An Aadhaar number in its printed groups is redacted on its check digit alone
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds "2345 6789 0124" with no context word
    Then the stored input has the number redacted as an Aadhaar number

  @unit
  Scenario: A grouped twelve-digit number that fails the Aadhaar check digit is left intact
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds "2345 6789 0125" with no context word
    Then the stored input still contains the number

  @unit
  Scenario: A CPF made of one repeated digit is left intact
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds "111.111.111-11"
    Then the stored input still contains the number

  # National ID and tax numbers of 40 countries with a check digit or a strict structure
  # (dev/docs/research/national-ids.md) are native essential identifiers, each with its own
  # marker. One cheap scan finds candidates by their written shape; only a candidate whose
  # check passes is redacted. Shapes that collide with everyday numbers are left out.
  @unit
  Scenario: A national ID number in its written form is redacted with its own marker
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a valid Spanish DNI and a UK National Insurance number written in groups
    Then the stored input holds [ES_NIF] and [UK_NINO] in their places

  @unit
  Scenario: Every national ID document is found in each written form it supports
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a valid number of each supported document in its usual written form
    Then each is found as its own entity

  @unit
  Scenario: A national ID shaped number whose check character fails is left intact
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds each supported document with a wrong check character
    Then the stored input still contains every number

  @unit
  Scenario: A national ID number glued to more letters or digits is left intact
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a valid PESEL inside a longer number, a path or an amount
    Then the stored input still contains it

  @unit
  Scenario: Trace ids, phone numbers, dates, amounts and order numbers are not national IDs
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds trace and span ids, a UUID, phone numbers, dates, amounts and order numbers
    Then the stored input is unchanged

  @unit
  Scenario: A selection of national ID kinds reads a shared shape as the selected kind
    Given a custom PII level for "web-app" that selects the Finnish identity code but not the Swedish personnummer
    When a trace is ingested whose input holds a number that passes both checks in their shared written form
    Then the stored input holds [FI_PERSONAL_IDENTITY_CODE] in its place

  @unit
  Scenario: A recent millisecond timestamp is a national ID only beside an ID word
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a recent millisecond timestamp that passes the Romanian CNP check
    Then the stored input still contains it
    And the same number after the word "CNP" is redacted as [RO_CNP]

  @unit
  Scenario: Strict redacts an Aadhaar number and a CPF with typed markers before the model runs
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested whose input holds a valid Aadhaar number, a valid CPF, a card number and a medical licence number
    Then the native floor writes [IN_AADHAAR], [BR_CPF], [CREDIT_CARD] and [MEDICAL_LICENSE] in their places

  # When a project's policy cannot be read, the analysis service still answers for the
  # requested level. The check-digit pass needs no policy, so it runs first.
  @unit
  Scenario: National IDs are masked even when the project's policy cannot be read
    Given the privacy policy for "web-app" cannot be read
    When a strict span, log record or metric point holds a valid Aadhaar number and a valid CPF
    Then each is masked as [IN_AADHAAR] and [BR_CPF] before the analysis service sees the text

  @unit
  Scenario: Secrets are masked when the project's policy cannot be read and LangWatch checks the text itself
    Given the privacy policy for "web-app" cannot be read
    And no analysis service is used
    When a span, a log record or a metric point holds a password under its own name and a bearer token
    Then both are masked, as the platform does by default

  @unit
  Scenario: Other countries' national IDs are masked when the project's policy cannot be read
    Given the privacy policy for "web-app" cannot be read
    When a span holds a valid UK National Insurance number, Canadian SIN and Dutch BSN
    Then each is masked with its own marker before the analysis service sees the text

  @unit
  Scenario: The unread-policy pass reads a long value to its end and only on the check digit
    Given the privacy policy for "web-app" cannot be read
    When a strict span holds a valid CPF after 260,000 other characters
    And another holds the word Aadhaar beside a number whose check digit fails
    Then the CPF is masked as [BR_CPF]
    And the number that fails its check digit reaches the analysis service unchanged

  # The custom level redacts exactly the identifiers a team selects. The
  # pattern-based selections run natively; selections that need the analysis
  # service are sent there only when chosen, so a custom level made entirely of
  # native identifiers never calls out.
  @integration
  Scenario: A custom level redacts only the selected identifiers natively
    Given a rule on "web-app" with a custom PII level selecting emails and CPF
    When a trace is ingested whose input contains an email, a CPF, and a credit card number
    Then the stored input has the email and CPF redacted
    And the stored input still contains the credit card number
    And the analysis service was not called

  @integration
  Scenario: A custom level reaches the analysis service only for the identifiers that need it
    Given a rule on "web-app" with a custom PII level selecting person names
    When a trace is ingested whose input contains a person's name
    Then the stored input has the name redacted
    And the analysis service was called

  # Phone numbers are the one essential identifier with neither a checksum nor a
  # nearby word to confirm them: any digit run that reads as a dialable number
  # matches. Machine identifiers hit that by accident, so a datestamped id such
  # as "hosted-eu-20260812-09" was stored as "hosted-eu-[PHONE_NUMBER]". Two
  # rules keep such identifiers whole. An attribute value that is exclusively
  # one identifier-shaped token (letters together with digits, a uuid, a hex
  # digest) is scanned only for the identifiers that prove themselves, which are
  # the checksum-validated ones and email addresses. And a phone number that
  # sits inside a longer token carrying letters is kept everywhere, prose
  # included. A value of digits and separators alone keeps no exemption, so a
  # phone number written on its own is still redacted.

  @unit
  Scenario: A datestamped identifier attribute value is not read as a phone number
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is the identifier "hosted-eu-20260812-09"
    Then the stored attribute still reads "hosted-eu-20260812-09"

  @unit
  Scenario: A digit run that reads as a phone number is still redacted in a sentence
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input reads "ref 2026081209 checkpoint"
    Then the stored input has the digit run redacted as a phone number

  @unit
  Scenario: An identifier mentioned inside a sentence keeps its digits
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input mentions the identifier "hosted-eu-20260812-09" between words
    Then the stored input still contains the whole identifier

  @unit
  Scenario: A phone number that is the whole attribute value is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is an international phone number
    Then the stored attribute has the phone number redacted

  @unit
  Scenario: A value of digits and separators with no letters is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is a digit run with a separator
    Then the stored attribute has the digit run redacted as a phone number

  @unit
  Scenario: A uuid or a digest attribute value is left alone
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with attributes whose whole values are a uuid and a hex digest
    Then the stored attributes still read as they were sent

  @unit
  Scenario: A host identifier that embeds an address is left alone
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is the host identifier "pod-10.0.0.1"
    Then the stored attribute still reads "pod-10.0.0.1"

  @unit
  Scenario: A card number inside an identifier-shaped value is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is a reference holding a valid card number
    Then the stored attribute has the card number redacted

  @unit
  Scenario: An email address that is the whole attribute value is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is an email address with digits in it
    Then the stored attribute has the email address redacted

  # The hold-out above only bites when nothing claims to have PROVEN its finding.
  # A recognizer marked self-proving keeps running on an identifier-shaped value,
  # on the promise that it carries a checksum or a marker no machine identifier
  # holds by accident. Two of them did not keep that promise, and a trace id is
  # not recoverable once a marker is written over it, because redaction runs
  # before the event store.
  #
  # The bitcoin address pattern matched on shape alone - any 26 to 35 character
  # token that starts with "1" or "3" and avoids the four look-alike characters -
  # so roughly one in sixty random 32-character hex trace ids was stored as a
  # crypto marker, at every level including the default. It now verifies the
  # address checksum, so real addresses are still redacted and hex ids are not.
  # The card pattern accepted any digit run that passes the Luhn check, which a
  # thirteen-digit millisecond timestamp does about one time in ten. It now also
  # asks whether a card scheme could have issued that number at that length,
  # which the timestamps cannot be: the only scheme numbering from a leading one
  # issues fifteen digits, and timestamps are thirteen, sixteen or nineteen. The
  # rule is deliberately narrow, because a range excluded here is a real card
  # number stored in the clear, so every other leading digit is still accepted.

  @unit
  Scenario: An opaque trace identifier survives redaction at the default level
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is a hex trace identifier starting with a one
    Then the stored attribute still reads as it was sent

  @unit
  Scenario: A corpus of random hex identifiers survives the native engine intact
    Given the resolved PII level for "web-app" is essential
    When two thousand random hex trace identifiers are ingested as whole attribute values
    Then every stored attribute still reads as it was sent

  @unit
  Scenario: A real bitcoin address is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is a valid bitcoin address
    Then the stored attribute has the address redacted

  @unit
  Scenario: A taproot address is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute whose whole value is a valid taproot address
    Then the stored attribute has the address redacted

  # A checksum is only as narrow as the grammar behind it. The character after
  # the "bc1" prefix is the witness version, read from a thirty-two character
  # alphabet, and bitcoin defines only the first seventeen of those. A token
  # carrying one of the other fifteen decodes to no address at all, so treating
  # it as one would put a marker over a value that was never a payment address.
  @unit
  Scenario: A token using a witness version bitcoin does not define is not an address
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute holding a checksum valid token whose witness version is seventeen
    Then the stored attribute still reads as it was sent

  # The same argument one level down. A checksum covers the characters, not what
  # they mean, so a token can clear it and still encode no output anyone could
  # pay to: a payload that does not unpack to whole bytes, one shorter or longer
  # than any witness program, or a version zero payload that is neither of the
  # two lengths that version allows.
  @unit
  Scenario: A token whose witness program bitcoin does not allow is not an address
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with an attribute holding a checksum valid token whose witness program length is not one bitcoin allows
    Then the stored attribute still reads as it was sent

  # BIP-173 defines a segwit address as case-insensitive, and QR encoders emit
  # the uppercase form because uppercase packs into a QR alphanumeric segment.
  # A wallet address pasted from a QR scan is the same address as the lowercase
  # one and is redacted the same way. Mixed case is not an address at all, and
  # stays untouched.
  @unit
  Scenario: An uppercase segwit address is redacted like its lowercase form
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a segwit address written in uppercase
    Then the stored input has the address redacted

  @unit
  Scenario: A millisecond timestamp is not read as a card number
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a thirteen digit millisecond timestamp that passes the Luhn check
    Then the stored input still contains the timestamp

  @unit
  Scenario: A timestamp is not read as a card number at any of its widths
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds millisecond, microsecond and nanosecond timestamps that pass the Luhn check
    Then the stored input still contains every timestamp

  @unit
  Scenario: A timestamp from the 2040s is not read as a card number
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a Luhn passing number inside the Mastercard range at a width Mastercard does not issue
    Then the stored input still contains the number

  @unit
  Scenario: Every card scheme in circulation is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds one valid card number from each scheme
    Then the stored input has every card number redacted

  @unit
  Scenario: A card number written without separators is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested whose input holds a card number written as one digit run
    Then the stored input has the card number redacted

  # The strict level adds names and locations, which need the external analysis
  # service. That service guesses from wording, and an opaque identifier gives it
  # nothing to go on, so it labels hex ids as people and places. Values are
  # therefore filtered before they leave the process: an attribute whose whole
  # value is one opaque identifier is never sent, and neither is an attribute
  # under one of the reserved trace and span identifier names whose value is
  # shaped like the address that name promises - hexadecimal, or a decimal run
  # of at most thirty-two digits. The name alone withholds nothing: anyone who
  # can write a span attribute can write one of those names, so a value that is
  # not an address is analysed like any other, which is what keeps an email
  # address parked under "metadata.trace_id" from being stored in the clear.
  #
  # "Opaque" has to be a high bar here, higher than the bar the native engine
  # uses, because holding a value back from this service is what stops a name or
  # a place ever being found in it. A value qualifies only when it carries a run
  # of at least sixteen letters and digits that no person would type: a hex
  # digest, or a run mixing letters with at least two digits. A hyphenated or
  # run-together name - "Elise-Marin-Van-Toren", "AnneMarieJohansson",
  # "Saint-Jean-Baptiste-Hospital" - has no such run, so it still goes for
  # analysis and is still redacted.
  #
  # Correlation attributes a customer fills in themselves - the user, customer,
  # thread and conversation identifiers - are deliberately NOT on the reserved
  # list. Customers routinely put an email address in them, and never analysing
  # them would store that email in the clear. They are covered by the same rule
  # as every other attribute: held back when the whole value is one opaque
  # identifier, analysed when it is personal data.

  @unit
  Scenario: An opaque identifier attribute value is never sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with an attribute whose whole value is a hex span identifier
    Then the analysis service never received that value
    And the stored attribute still reads as it was sent

  @unit
  Scenario: A reserved trace identifier attribute is never sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a reserved trace identifier attribute
    Then the analysis service never received that value

  # Model, provider and tool names are set by code, never typed by the end user,
  # and the name detector misreads them: a bare model id such as
  # "claude-sonnet-4-6" reads to it as a first name. They go to the analysis
  # service in the same request as everything else, and only the name and place
  # findings on them are dropped, by attribute name and only while the value is
  # one token, so prose or an email address written under one of those names is
  # still analysed in full. Every other finding is still redacted.
  @unit
  Scenario: A model or tool name attribute is never redacted as a name
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a model name attribute whose value reads like a first name
    Then any name found in that value is dropped
    And the analysis service still looked for other identifiers in it
    And the stored attribute still reads as it was sent

  # The exemption is a closed list, so each key the platform writes or reads a
  # model, provider, agent or tool name under must be on it (tasks#1048).
  @unit
  Scenario: Every key the platform writes a model, provider, agent or tool name under is spared name detection
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a name under "gen_ai.agent.name", "agent.name", "system.name", "ai.model", "langwatch.model" or "llm.model"
    Then any name found in that value is dropped
    And the stored attribute still reads as it was sent
  @unit
  Scenario: A person name written under a newly reserved key is still redacted
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with "gen_ai.agent.name" holding a person name with a space
    Then the stored attribute has the name redacted
  @unit
  Scenario: A model name attribute costs no extra analysis request
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a model name attribute and a free text attribute
    Then both values go to the analysis service in one request

  @unit
  Scenario: A name found in a model name is dropped while a phone number beside it is redacted
    Given the analysis service finds a person and a phone number in a model name value
    When the value is redacted
    Then only the phone number is replaced by its marker

  @unit
  Scenario: A first-person pronoun the analysis service reads as a person is not redacted
    Given the analysis service finds "I" or "I'm" or "I've" as a person in an assistant's reply
    When the reply is redacted at the strict level
    Then the pronoun stays in the text
    And a real name found beside it is still replaced by its marker

  @unit
  Scenario: A first-person pronoun in escaped JSON stays when the model's mask is kept
    Given the model reads the escaped JSON text {"content":"I'm sorry, Ivan.\nBye"} and finds "I'm" and "Ivan" as persons
    When the text is redacted at the strict level
    Then "I'm" stays in the text
    And "Ivan" is replaced by its marker

  @unit
  Scenario: The masked text of an evaluated text leaves out a pronoun finding
    Given the model finds "I" and "Ivan" as persons in "I am Ivan"
    When the text is evaluated
    Then the evaluator reports one finding
    And its masked text is "I am <PERSON>"

  @unit
  Scenario: A finding that cannot be placed keeps the service's full redaction
    Given the analysis service returns a finding that falls outside the text
    When the text is redacted
    Then the service's own masked text is kept

  @unit
  Scenario: Overlapping findings in a model name are redacted as one span
    Given the analysis service finds two overlapping identifiers in a model name value
    When the value is redacted
    Then the whole overlapping span is replaced by one marker

  @unit
  Scenario: A model name whose findings cannot be placed keeps the full redaction
    Given an older analysis service that returns no finding positions for a model name value
    When the value is redacted
    Then the analysis service's own redaction is kept, names included

  @unit
  Scenario: A model name the analysis service would strip keeps the full redaction
    Given a model name value that starts or ends with whitespace the analysis service strips, such as a next-line character
    When the value is redacted
    Then the analysis service's own redaction is kept, and no character of an identifier is left raw

  @unit
  Scenario: The fallback detector also keeps a model name's name findings
    Given the resolved PII level for "web-app" is strict
    And the analysis service is unavailable
    When a trace is ingested with a model name attribute and a free text attribute
    Then the fallback detector keeps name findings on the model name only

  @unit
  Scenario: A spared name an exception keeps still blocks an overlapping finding on the fallback detector
    Given the fallback detector finds a name the policy's exceptions keep and a phone number that overlaps it in a model name value
    When the value is redacted
    Then the name stays readable and only the phone number beyond it is masked

  @unit
  Scenario: Prose written under a model name attribute is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a model name attribute whose value is a person name with a space
    Then the analysis service received that value

  @unit
  Scenario: An email address written under a model name attribute is still redacted
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a model name attribute whose value is an email address
    Then the stored attribute has the email address redacted
    And the analysis service never received the email address in the clear

  @unit
  Scenario: A phone number written under a model name attribute is still redacted
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a model name attribute whose value is a phone number
    Then the stored attribute has the phone number redacted

  # Only name and place detection is skipped, so the native pass is never
  # relied on for the rest: where it does not run, or does not cover an
  # identifier, the analysis service still looks for it.
  @unit
  Scenario: Without a resolved policy a model name attribute is still scanned for other identifiers
    Given no PII policy can be resolved for the project
    When a trace is ingested with a model name attribute whose value is a phone number
    Then the analysis service looked for phone numbers in that value

  @unit
  Scenario: A model name attribute is still scanned for the non-name identifiers a custom level selects
    Given the resolved PII level for "web-app" is custom with a name and a national id selected
    And secrets redaction is off
    When a trace is ingested with a model name attribute
    Then the analysis service looked for the national id in that value
    And any name found in that value is dropped

  @unit
  Scenario: A model name attribute is not submitted when only names are selected
    Given the resolved PII level for "web-app" is custom with only a name selected
    And secrets redaction is off
    When a trace is ingested with a model name attribute
    Then the analysis service never received that value
    And the stored attribute still reads as it was sent

  # The span kind is one word from a fixed list - "agent", "workflow", "llm" and
  # the rest - and the name detector reads some of those words as first names,
  # so top-level spans stored "[PERSON]" as their kind. A known kind cannot
  # carry personal data, so it is held back from every pass. The hold-out goes
  # on the exact list, not the shape: anyone can write the span kind attribute,
  # so a name written under it is analysed like any other value.
  @unit
  Scenario: A known span kind is never sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a span kind attribute holding a known kind
    Then the analysis service never received that value
    And the stored attribute still reads as it was sent

  @unit
  Scenario: A name written under the span kind attribute is still redacted
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a person's name under the span kind attribute
    Then the stored attribute is replaced by its marker

  # The reserved names are not a namespace anyone owns. Attributes arrive on the
  # ingestion endpoint spelled exactly as the sender wrote them, so a sender can
  # put an email address under a trace identifier name - by mistake or on
  # purpose - and a rule that went on the name alone would then store that email
  # in the clear forever. The name earns the exemption only for a value that
  # could be the address it promises, which is to say hexadecimal or decimal.
  @unit
  Scenario: A reserved trace identifier name holding an email address is redacted at the strict level
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a reserved trace identifier attribute whose value is an email address
    Then the stored attribute has the email address redacted
    And the analysis service never received the email address in the clear

  @unit
  Scenario: A reserved trace identifier name holding an email address is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute whose value is an email address
    Then the stored attribute has the email address redacted

  # A decimal trace identifier and a card number are the same shape, so no rule
  # reading the value alone can separate them. What separates them is proof: the
  # reserved name stands the shape-only detectors down, the way it does for any
  # identifier, and leaves running the ones that can prove what they are looking
  # at. A number carrying a card checksum inside a range a scheme actually
  # issues is redacted whatever attribute it arrives under.
  @unit
  Scenario: A card number written under a reserved trace identifier name is still redacted
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute whose value is a valid card number
    Then the stored attribute has the card number redacted

  # The reserved names buy an exemption from the two secret rules that judge a
  # token by its shape alone, because a trace identifier minted as a random body
  # looks exactly as random as a key. "traceid" and "spanid" carry no
  # underscore, so the ordinary rule for identifier-named attributes cannot
  # reach them and the reserved list is the only thing that can.
  #
  # That exemption reads the value too. The ingestion endpoint forwards
  # attribute names exactly as the sender wrote them, so a reserved name is a
  # claim by whoever sent the span and nothing more; if the name alone bought
  # the exemption, anyone could park a credential under "metadata.traceid" and
  # keep the shape rules off it.
  @unit
  Scenario: A reserved trace identifier name keeps the address it promises
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute holding a decimal address
    Then the stored attribute still reads as it was sent

  @unit
  Scenario: A reserved trace identifier name does not exempt a credential
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute holding a token only the shape rules can match
    Then the stored attribute has the token redacted

  # A decimal identifier of eleven digits is the shape of an international
  # phone number, and nothing in the value says otherwise. It is the one
  # decimal width where the reserved name changes what gets stored, which makes
  # it the case worth stating: every other width survives redaction whether the
  # name is reserved or not. The same value under an unreserved name is
  # redacted, so what is being described here is the name and not the value.
  @unit
  Scenario: A decimal trace identifier a phone detector claims is kept under a reserved name
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute whose decimal value reads as a phone number
    Then the stored attribute still reads as it was sent
    And the same value under an unreserved attribute name has the phone number redacted

  # The reserved list earns its keep on exactly this case, so it is worth
  # stating on its own. The names without an underscore are the ones no other
  # rule can reach: an attribute ending in "_id" is already exempt by a suffix
  # rule older than this list, and a value long enough to look random is already
  # held back by its shape. A short decimal address under a name like "traceid"
  # has neither, so the reserved list is the only thing standing between it and
  # a phone-number marker written over it permanently.
  @unit
  Scenario: A reserved name keeps an address the shape rule is too short to see
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a short decimal trace address under a reserved name carrying no identifier suffix
    Then the stored attribute still reads as it was sent
    And the same value under an unreserved attribute name has the phone number redacted

  # A customer sending metadata to the ingestion endpoint does not have it
  # stored under the name they wrote. It is carried under one of the product's
  # own namespaces through ingestion and put back to its plain name only once
  # the trace is assembled, which is after redaction has had its say. There is
  # more than one such namespace and they all collapse to the same plain name,
  # so the reserved names have to be recognised under every spelling, or they
  # protect only a caller writing raw OpenTelemetry attributes by hand.
  #
  # This covers senders that put metadata in attribute NAMES: the ingestion
  # endpoint itself and the Go SDK. The Python and TypeScript SDKs send all
  # custom metadata as a single JSON-encoded attribute, which is unpacked after
  # redaction, so a reserved name inside that blob is not seen here at all.
  @unit
  Scenario: Caller metadata keeps a reserved trace identifier through the REST collector rewrite
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested whose caller metadata holds a reserved trace identifier written in decimal
    Then the stored metadata still reads as it was sent
    And the analysis service never received that value

  @unit
  Scenario: A corpus of opaque identifiers is never sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with attributes holding hex identifiers, dashed uuids and prefixed ULIDs
    Then the analysis service received none of them

  @unit
  Scenario: A corpus of short opaque tokens is almost never sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with twelve hundred short hex span identifiers and prefixed ULIDs
    Then the analysis service received fewer than one in a hundred of them

  @unit
  Scenario: A corpus of written names is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with two thousand generated names as attribute values
    Then the analysis service received every one of them

  @unit
  Scenario: Prose that holds a name is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with an attribute whose value is a sentence naming a person
    Then the analysis service received that sentence

  # Holding a value back is decided on the WHOLE value, never on a part of it.
  # Carrying an identifier is not the same as being one: a sentence that quotes
  # a trace id is still a sentence, and the words around the id are exactly what
  # the analysis pass exists to read. Deciding on a part would mean any message
  # with a request id in it stopped being scanned for names.
  @unit
  Scenario: Prose that quotes an opaque identifier is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with an attribute whose value is a sentence naming a person next to a trace identifier
    Then the analysis service received that sentence

  @unit
  Scenario: A customer identifier that holds a person name is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with a user identifier attribute whose value is a person name
    Then the analysis service received that value

  @unit
  Scenario: A hyphenated or run-together name is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with attributes holding names written with hyphens, with dots and with no separator at all
    Then the analysis service received every one of them

  @unit
  Scenario: A place written as one hyphenated token is still sent for analysis
    Given the resolved PII level for "web-app" is strict
    When a trace is ingested with an attribute whose value is a hyphenated place name
    Then the analysis service received that value

  @unit
  Scenario: A reserved identifier attribute survives even when its value is all digits
    Given the resolved PII level for "web-app" is essential
    When a trace is ingested with a reserved trace identifier attribute written in decimal
    Then the stored attribute still reads as it was sent

  @unit
  Scenario: Log attributes hold opaque identifiers back from analysis
    Given the resolved PII level for "web-app" is strict
    When a log record is ingested with an attribute whose whole value is a hex identifier
    Then the analysis service never received that value
    And the analysis service received the log body

  @unit
  Scenario: Metric attributes hold opaque identifiers back from analysis
    Given the resolved PII level for "web-app" is strict
    When a metric is ingested with one attribute holding a hex identifier and another holding prose
    Then the analysis service never received the identifier
    And the analysis service received the prose

  # A record can arrive keyed by a flattened path rather than by the attribute's
  # own name, with a side table carrying the real names. The hold-out decides on
  # the name, so it has to be told the real one on the submission path too, not
  # only where the value is rewritten in place.
  @unit
  Scenario: A flattened attribute is held out under its real name
    Given the resolved PII level for "web-app" is strict
    When a log record is ingested with two flattened attributes carrying the same identifier, one named as a reserved trace address and one not
    Then the analysis service received that value exactly once
    And the analysis service received the log body

  # Detection heuristics over-trigger on business identifiers that merely look
  # like PII: a 14-digit reservation number reads as a credit card, an
  # "orders@acme.internal" queue address reads as a personal email. Exception
  # patterns are the release valve: a scope lists regexes for its own known-safe
  # formats, and a detected span whose ENTIRE matched text matches one of them
  # is left as it was. Exceptions never widen detection; they only veto
  # individual matches, and everything else in the same text is still redacted.
  # Like custom secret patterns they union down the cascade and are validated
  # (compile + ReDoS analysis) at save time, never at ingestion.

  @integration
  Scenario: An exception pattern keeps a business identifier while other PII is still redacted
    Given a rule on "web-app" with an exception pattern for 14-digit numbers starting with "00"
    When a trace is ingested whose input contains a 14-digit reservation number starting with "00" and an email address
    Then the stored input still contains the reservation number
    And the stored input has the email address redacted

  @integration
  Scenario: An exception must cover the whole detected value
    Given a rule on "web-app" with an exception pattern for the literal prefix of an email domain
    When a trace is ingested whose input contains an email address on that domain
    Then the stored input has the email address redacted

  @integration
  Scenario: Exception patterns union down the cascade
    Given a rule on organization "acme" with an exception pattern for reservation numbers
    And a rule on "web-app" with an exception pattern for internal queue addresses
    When a trace is ingested whose input contains a reservation number and an internal queue address
    Then the stored input still contains both identifiers

  # At the strict level the analysis service re-scans for names and locations.
  # When exceptions are configured, the pattern-based identifiers are handled
  # exclusively by the native pass (where exceptions apply), and the analysis
  # service is scoped to the identifiers only it can detect, so it cannot
  # re-redact a value an exception kept.
  @integration
  Scenario: Exceptions hold at the strict level
    Given a rule on "web-app" with the strict PII level and an exception pattern for reservation numbers
    When a trace is ingested whose input contains a reservation number
    Then the stored input still contains the reservation number

  @integration
  Scenario: An unsafe exception pattern is rejected when saving the rule
    When an admin tries to save a PII exception pattern that is a catastrophic-backtracking regex
    Then the request is rejected with a validation error

  # An exception is the only pattern in this feature that REMOVES redaction, so
  # a catch-all fails open rather than closed: anchored to the whole detected
  # span, something like ".*" or "\d+" matches every finding and turns the PII
  # pass off entirely while the level still reads as active in the UI. Save-time
  # validation rejects a pattern that matches values of unrelated kinds, so an
  # exception has to describe one identifier shape. A too-broad custom SECRET
  # pattern only over-redacts, so it is not held to this.
  @integration
  Scenario: An over-broad exception pattern is rejected when saving the rule
    When an admin tries to save a PII exception pattern that matches any value
    Then the request is rejected with a validation error
    And a pattern describing one specific identifier shape is still accepted

  # Detectors that cannot match without a particular character are skipped on
  # text that does not contain it — an address pattern never runs on text with
  # no "@" in it. This is a speed change with no behaviour attached: on that
  # text the detector would have found nothing anyway. It earns its place
  # because these patterns are scanned from every position, and the address one
  # alone was a measurable share of ingestion time.
  #
  # The risk is a detector claiming a character it does not truly need, which
  # would stop it finding real personal data. The scenarios below are the ones
  # that would fail if that happened.
  #
  # Bindings: packages/redaction/src/__tests__/essentialPii.prefilter.unit.test.ts
  @unit
  Scenario: Personal data is still redacted when the text holds no address marker
    When a trace is ingested whose input contains a card number, an IBAN, an IP
      address and a social security number, and no address marker anywhere
    Then all four are still redacted

  @unit
  Scenario: Skipped detectors still find their own kind of personal data
    When a trace is ingested whose input contains an email address, a wallet
      address and an IPv6 address
    Then each one is redacted

  @unit
  Scenario: A long value holding no personal data is returned unchanged
    When a trace is ingested whose input is a long opaque token
    Then the stored input is byte-for-byte what was sent

  # Finding an address used to take time that grew with the square of the
  # value's length: the address pattern was retried from every position of a
  # long run of letters and digits. One large span (an embedded image, a token
  # or a hash beside an "@") held a worker for over a minute, and every other
  # job on it waited. The address is now found in one pass, and it finds the
  # same addresses the pattern did.
  #
  # Bindings: packages/redaction/src/__tests__/essentialPii.emailScan.unit.test.ts
  @unit
  Scenario: A large value beside an address marker does not hold up the worker
    When a trace is ingested whose input is a value of 250,000 characters,
      one long run of letters and digits with an "@" beside it
    Then redaction of that value finishes within a second

  @unit
  Scenario: Every address in packed text is redacted, and look-alikes are left alone
    When a trace is ingested whose input packs addresses against each other
      and against text that only looks like an address
    Then each address is replaced by an address marker
    And text with no domain ending after its "@" is left as it was

  # Phone numbers are the same idea again, counted in digits rather than in
  # characters: text whose longest run of digits is shorter than any phone
  # number is skipped. A trace full of version numbers, token counts and
  # timestamps is the ordinary case, and it used to cost more than the rest of
  # redaction together.
  #
  # A phone number is redacted wherever its country writes it, so the shortest
  # number in use anywhere stays above the length that decides the skip.

  @unit
  Scenario: A phone number is redacted whatever country it belongs to
    When a trace is ingested whose input contains phone numbers from every
      country, written the way each country writes them
    Then every one of them is redacted

  @unit
  Scenario: Numeric text that is no phone number is left alone
    When a trace is ingested whose input carries version numbers and counts but
      no run of digits long enough to be a phone number
    Then the stored input is unchanged

  # A number written the national way, with a trunk 0 or local digit groups and
  # no country code, is not a valid US number, so the default reading misses
  # it. The floor reads it again in the common regions (Europe, Australia,
  # India, Brazil). Only a mobile, or a landline written with its area code
  # and digit groups, counts; a bare run without a leading 0 never does. A
  # mobile written without a leading 0 or bracketed area code (Spain, Italy,
  # Portugal, India) also needs a phone word just before it: on real trace text
  # that shape was mostly product codes, ids and table cells.
  #
  # Bindings: packages/redaction/src/__tests__/essentialPii.nationalPhones.unit.test.ts

  @unit
  Scenario: A phone number written without its country code is redacted
    When a trace is ingested whose input contains mobile numbers written the
      national way in the United Kingdom, the Netherlands, Germany, France,
      Belgium, Spain, Italy, Portugal, Ireland, Austria, Switzerland,
      Australia, India and Brazil
    Then every one of them is redacted

  @unit
  Scenario: A barcode, date, timestamp or order number is not read as a national phone number
    When a trace is ingested whose input carries barcodes, dates, timestamps,
      invoice numbers, order numbers and decimals
    Then the stored input is unchanged

  @unit
  Scenario: A digit group without a leading zero and no phone word nearby is left alone
    When a trace is ingested whose input carries a nine or ten digit run in
      groups, with no leading 0, no area code and no phone word before it
    Then the stored input is unchanged

  @unit
  Scenario: A grouped IBAN, a VAT number, a product code or a table cell is not read as a phone number
    When a trace is ingested whose input carries a grouped IBAN, a VAT number,
      a code ending in a single check digit, a postal code, a log line and a
      table of numbers
    Then the stored input is unchanged
