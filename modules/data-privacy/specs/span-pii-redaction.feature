Feature: Redacting personal data out of a span at ingestion

  Every span a customer sends is scrubbed once, at the door, and the original
  is never stored. That makes redaction the only chance to get it right: a
  detail this pass misses is in ClickHouse for the retention period, and a
  detail it removes cannot be recovered by anyone, support included.

  Two passes run, in this order. The NATIVE floor runs in process in
  TypeScript with no external call: the secrets scrubber and the
  pattern-and-checksum recognizers for the identifiers a regex can prove
  (emails, phones, cards, IBANs, national IDs). Every level but Strict and a
  custom level that selected names, places or a few national IDs stops there.
  The STRICT pass then sends what is left to the LangWatch PII model, the only
  detector for what a regex cannot decide. There is no other detector behind
  it: when the model cannot answer, the redaction step fails and the queue
  retries the event, then dead-letters it once its retries are spent. A span
  is never stored with that pass skipped or answered by anything else.

  @unit
  Scenario: The essential level scrubs in process and calls nothing
    Given a scope whose resolved policy names the essential PII level
    When a process redacts a span carrying an email address
    Then the address is replaced by its own typed marker
    And no external analysis call is made

  @unit
  Scenario: The floor covers every part of a span that carries text
    Given a scope whose resolved policy names the essential PII level
    When a process redacts a span with personal data in its events, links, status message and resource attributes
    Then every one of them is scrubbed

  @unit
  Scenario: The strict level runs the floor first and escalates for the rest
    Given a scope whose resolved policy names the strict PII level
    When a process redacts a span carrying both a name and an email address
    Then the PII model receives text whose email address is already redacted
    And the name it returns is applied to the span

  @unit
  Scenario: A policy with exceptions narrows what leaves the process
    Given a scope whose resolved policy names the strict PII level and carries do-not-redact exceptions
    When a process redacts a span
    Then the model call asks only for the identifiers the native engine cannot detect

  @unit
  Scenario: A custom level sends only the identifiers it selected and the native engine cannot detect
    Given a scope whose resolved policy names a custom selection of identifiers
    When a process redacts a span
    Then the native engine handles the selections it can
    And the PII model is asked only for the remaining selections
    And a selection the native engine covers entirely makes no external call

  @unit
  Scenario: The analysis request turns off every identifier the call did not ask for
    Given a custom selection whose only model-only identifier is person names
    When the batch is sent to the PII model
    Then the request asks for person names
    And it turns off credit card numbers, email addresses and every other identifier by name

  @unit
  Scenario: An explicit policy level beats the level the ingestion call asked for
    Given a scope whose resolved policy names a level other than the platform default
    When a process redacts a span whose ingestion call asked for a different level
    Then the policy's level is the one enforced

  @unit
  Scenario: The ingestion call may escalate while the policy sits at the default
    Given a scope whose resolved policy is at the platform default
    When a process redacts a span whose ingestion call asked for the strict level
    Then the PII model is called

  @unit
  Scenario: A development stack with no model marks the span rather than hiding the gap
    Given a scope whose resolved policy names the strict PII level
    And a deployment outside production that names no PII model
    When a process redacts a span
    Then the native floor still scrubbed the pattern-based identifiers
    And the span carries the marker that says the deep redaction did not complete
    And redacting the same span again does not stamp the marker twice

  @unit
  Scenario: A Strict span the model cannot answer fails its step and is never stored
    Given a scope whose resolved policy names the strict PII level
    When the PII model is not configured in production, refuses the organization, refuses the call, times out, is throttled or its breaker is open
    Then the redaction step throws and the span is not stored
    And a development stack with a model configured fails the same way
    And no other detector is called

  @unit
  Scenario: A policy that cannot be read fails the step instead of redacting less
    Given a span whose project's privacy policy cannot be loaded
    When a process redacts it
    Then the redaction step throws so the queue retries it

  @unit
  Scenario: Without enforcement or a tenant the request's own level applies
    Given a process with native enforcement turned off, or a span with no tenant
    When it redacts a span
    Then the native floor runs at the level the ingestion call asked for, secrets left as they were
    And a Strict request still goes to the PII model, which refuses a batch with no project

  @unit
  Scenario: A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated
    Given a strict span whose string values hold more than 1,000,000 characters in all
    When a process redacts it
    Then the first 1,000,000 characters are sent to the model and stored redacted
    And the value that crosses the limit is stored as its redacted head followed by the truncation marker
    And every value after it is stored as the truncation marker alone
    And no character past the limit is stored as it was

  @unit
  Scenario: The span budget never splits a surrogate pair
    Given a value whose 1,000,000th character is the first half of a surrogate pair
    When a process redacts the span
    Then the pair stays out of what is sent, and is replaced by the truncation marker

  @unit
  Scenario: Log records and metric points are truncated the same way
    Given a strict log record or metric point whose values hold more than 1,000,000 characters
    When a process redacts it
    Then the first 1,000,000 characters are redacted and the rest is replaced by the truncation marker

  @unit
  Scenario: A batch answered with the wrong number of results is refused
    Given a PII model that answers with fewer results than it was asked about
    When a process redacts a span
    Then the span is refused rather than having one value written over another

  @unit
  Scenario: A credential named by its attribute is scrubbed whatever it looks like
    Given a scope whose resolved policy has secrets redaction on
    When a process redacts a span carrying an authorization header attribute
    Then the whole value is replaced

  @unit
  Scenario: A record identifier stays addressable
    Given a scope whose resolved policy has secrets redaction on
    When a process redacts a span whose attribute name says the value is an identifier
    Then the identifier is left as it was
    And a real vendor credential parked under that name is still scrubbed

  @unit
  Scenario: A do-not-redact exception preserves its whole matched text
    Given a scope whose resolved policy carries a do-not-redact exception
    When a process redacts text the exception covers entirely
    Then the text is left as it was
    And a different finding of the same kind is still redacted
    And an exception matching only a prefix carves no hole out of a longer identifier

  @unit
  Scenario: A checksum-backed identifier is not redacted on shape alone
    Given text carrying a digit run shaped like a card number or a taxpayer id
    When a process redacts it
    Then a run that fails its checksum is left as it was
    And a run that passes is replaced by its own typed marker

  @unit
  Scenario: An ambiguous digit run needs a nearby word
    Given text carrying a bare nine-digit run
    When a process redacts it
    Then the run is left as it was
    And the same run beside the word that names it is redacted

  @unit
  Scenario: One attribute value that is a machine identifier keeps its shape
    Given an attribute value that is exclusively one identifier-shaped token
    When a process redacts it
    Then only the recognizers that prove their own finding run against it
    And the same digits in free text are still read as personal data

  @unit
  Scenario: The two identifier lists say the same thing in both processes
    Given the identifiers each redaction level covers
    Then the native list is the application's essential list, in its order
    And the model's list is the application's strict list, in its order
    And the two sides are disjoint and together cover the whole strict list
    And every identifier either engine detects can be named by a redaction marker

  @unit
  Scenario: The settings picker offers each identifier under the level that detects it
    Given the two label maps the custom picker renders
    Then the essential map is exactly the native engine's list
    And the strict-added map is exactly the identifiers only the PII model detects
    And the Brazilian CPF is offered as essential, being the one native-only identifier

  @unit
  Scenario: The analysis request is the one the service expects
    Given a process that composed the PII model's transport from its configuration
    When it sends a batch
    Then the model is asked to detect the call's entity list for the batch
    And the whole text is sent, with nothing put back unscanned
    And the model's angle-bracket markers are normalized to the platform's brackets

  @unit
  Scenario: An operator can see the analysis calls from either process
    Given the analysis metrics this process pushes
    Then they carry the application's three series names
    And each call, duration and outcome is counted under the PII model's own labels

  @unit
  Scenario: The marker for an incomplete strict pass is the one the read path looks for
    Given the marker a partly-completed strict pass leaves behind
    Then it is the attribute name the application stamps

  @unit
  Scenario: The privacy variables are read the way the application reads them
    Given a process resolving its configuration
    Then redaction is on without any variable being set
    And the native floor is turned off only by the application's own spelling
    And the only detector setting is the PII model's endpoint

  @unit
  Scenario: The privacy graph builds end to end from what the process already holds
    Given the booted data-privacy module with no PII model named
    When a peer asks it to redact a span carrying an email address
    Then the span comes back scrubbed by the native floor

  @unit
  Scenario: A peer redacts a span through the data-privacy API
    Given a span whose input carries an email address
    When a peer hands it to the data-privacy API's span redaction at the essential level
    Then the address is redacted in place

  @unit
  Scenario: Whether the model is configured is asked once
    Given a process whose configuration names the PII model's endpoint
    When the redaction pass asks whether the model is configured
    Then it asks the model with an empty batch that sends nothing
    And it asks again only after an answer failed

  # The PII redaction model is the only detector behind Strict. Routing decides
  # whether an organization may use it and whether it is priced; an organization
  # it refuses gets no redaction from anything else, so its Strict spans fail.

  @unit
  Scenario: A Strict batch goes to the PII redaction model
    Given a deployment that names the PII redaction model
    And the project's organization may use it
    When a strict batch is analysed
    Then the model answers it and nothing else is called
    And the model's rollout flag is not read

  @unit
  Scenario: A custom level's model-only identifiers go to the PII redaction model too
    Given a deployment that names the PII redaction model
    When a batch of a custom policy that selected person names is analysed
    Then the model answers it, asked only for the selected identifiers
    And it is routed and priced as a Strict batch

  # Self-hosted, the model comes with the Enterprise licence and has no usage price. Routing
  # follows the organization's active plan. An expired licence does not keep the model.

  @unit
  Scenario: A self-hosted organization without an Enterprise licence cannot redact Strict
    Given a self-hosted deployment that names the PII redaction model
    And the organization's active plan is not Enterprise, or its licence expired
    When a strict batch is analysed
    Then the model is not called and the step fails with the reason not_licensed
    And nothing is priced

  @unit
  Scenario: A self-hosted organization with an Enterprise licence goes to the PII redaction model
    Given a self-hosted deployment that names the PII redaction model
    And the organization's active plan is Enterprise
    When a strict batch is analysed
    Then the model answers it, recorded at a price of zero

  @unit
  Scenario: A self-hosted organization's plan is read once a minute
    Given a self-hosted deployment that names the PII redaction model
    When several strict batches of one organization are analysed within a minute
    Then the organization's plan is read once
    And a plan that cannot be read fails the step with the reason routing_error

  @unit
  Scenario: LangWatch Cloud routes the model without reading the plan
    Given a LangWatch Cloud deployment that names the PII redaction model
    And the organization is on the free list or accepted the price, on a plan other than Enterprise
    When a strict batch is analysed
    Then the model answers it and the plan is not read

  # On LangWatch Cloud a priced organization reaches the model only once an organization admin
  # accepted its price (ADR-201 decision 15). The free list needs no acceptance, and self-hosted
  # never reads either.

  @unit
  Scenario: A Strict organization that never accepted the price cannot redact Strict
    Given a LangWatch Cloud deployment that names the PII redaction model
    And the organization is not on the free list, with no recorded acceptance of its price
    When a strict batch is analysed
    Then the model is not called and the step fails with the reason not_accepted
    And nothing is priced

  @unit
  Scenario: An organization that accepted the price goes to the model and is priced
    Given a LangWatch Cloud organization not on the free list
    And an organization admin accepted the model's price
    When a strict batch is analysed
    Then the model answers it and one priced fact is recorded at the published rate

  @unit
  Scenario: An organization on the free list reaches the model with no acceptance
    Given a LangWatch Cloud organization on the free list, that never accepted the price
    When a strict batch is analysed
    Then the model answers it and the call is recorded at a price of zero
    And whether the organization accepted the price is not read

  @unit
  Scenario: The free list and the acceptance are read once a minute per organization
    Given a LangWatch Cloud organization
    When several strict batches of the organization are analysed within a minute
    Then its free-list entry and its acceptance are each read once
    And a free list or an acceptance that cannot be read fails the step with the reason routing_error, priced for nobody

  @unit
  Scenario: A free-list change during a model call never prices that call
    Given a LangWatch Cloud organization on the free list when its batch is routed to the model
    When the organization leaves the free list while the model is still answering
    Then the call is recorded at a price of zero, as it was routed
    And the free list is not read again to price it

  @unit
  Scenario: A model failure fails the redaction step, never stores unredacted text
    Given an organization on the PII redaction model
    When the model refuses, runs out of time, is throttled, or its routing cannot be decided
    Then the redaction step throws a PiiModelRedactionFailed error naming the reason, and no text
    And the queue retries the event, and dead-letters it once its retries are spent
    And nothing is priced

  @unit
  Scenario: A failed redaction step is counted and logged at error for the alert
    Given an organization on the PII redaction model
    When a redaction step fails for any reason
    Then pii_model_redaction_failures is incremented with that reason
    And an error line carries the event pii_model_redaction_failed, the reason, the counts and ids, and no text
    And one such line goes out per reason and organization per minute, carrying how many failures it stands for

  @unit
  Scenario: A slow model call is aborted at 50 seconds
    Given an organization on the PII redaction model
    When the model has not answered after 50 seconds
    Then the model invoke is aborted, not just left running in the background
    And the redaction step fails with the reason timeout

  @unit
  Scenario: A model that times out is skipped for two minutes
    Given an organization on the PII redaction model
    When a model call in this process times out or is throttled
    Then for the next two minutes every routed batch fails at once without calling the model
    And each such batch is counted with the reason breaker_open
    And after two minutes one batch tries the model while the others still fail
    And when that try answers, every batch goes to the model again
    And when that try times out too, the model is skipped for another two minutes
    And a refusal or a bad answer does not skip the model
    And a batch that set off before the timeout and answers late does not end the cool-down

  @unit
  Scenario: A deployment that names no model refuses Strict in production
    Given PII_REDACTION_MODEL_ENDPOINT is not set
    When a strict batch is analysed in production
    Then the step fails with the reason not_configured
    And neither the project's organization nor any flag is read

  @unit
  Scenario: The model's Lambda answer is read through the Web Adapter prelude
    Given the model reached through its Lambda alias
    When a batch is sent
    Then the invoke is an HTTP event for the model's detection route
    And only a framed 2xx answer with one result per text is accepted
    And a missing prelude, a non-2xx status, a function error or a truncated answer is refused

  # ADR-207: a long span split across model calls by the caller, with no upper cap.

  @unit
  Scenario: A long batch is split across model calls and masked where the model found it
    Given an organization on the PII redaction model
    When a strict batch holds more than 8,000 characters in all its texts
    Then every split call to the model carries at most 4,000 characters
    And a text over 4,000 characters is cut at whitespace into pieces, each repeating at least the last 200 characters of the one before it
    And a piece that would be under 2,000 characters is cut inside a word instead, the overlap covering that cut
    And only after a whitespace run longer than 800 characters may the next piece repeat less, as no value spans it
    And texts of 4,000 characters or less are packed whole into calls
    And every finding is masked on the characters the model found it on

  @unit
  Scenario: The 8,000 character limit routes a batch to one call or split calls
    Given an organization on the PII redaction model
    When a strict batch holds 8,000, 8,001 or 40,000 characters, counted after Essential masking
    Then 8,000 goes to the model in one call, and 8,001 and 40,000 are split
    And no batch is refused for its length

  @unit
  Scenario: A whole text in a split call keeps the model's own masked text
    Given a split batch that also holds a short JSON text and a short spared text, each sent whole
    When the model answers them
    Then each keeps exactly the masking a single call would give it

  @unit
  Scenario: A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked
    Given a split batch with names, addresses and IBANs planted at the 4,000 and 8,000 character cuts and across the overlap
    When the model finds each of them in the pieces it sees
    Then the masked text equals the text with each planted value replaced by its marker, and every other character unchanged
    And a name found short in one piece and whole in the next is masked over the widest range, labelled by the higher-scoring finding

  @regression
  Scenario: A piece the model could reshape fails the step
    Given a split batch
    When one of its pieces holds a backslash and reads as JSON on its own, NaN and Infinity included
    Then the step fails with the reason unplaceable and no piece's findings are used
    And a piece is never cut to start or end on a character the model trims, U+0085 included

  @regression
  Scenario: A long text sent again is cleared from the first answer, not sent to the model again
    Given an organization on the PII redaction model
    And a span whose texts are a 3,000-character system prompt and a short user message
    When a second span within ten minutes carries the same system prompt and a new message
    Then the model is sent only the new message
    And the system prompt is cleared as the model cleared it the first time
    And each span is priced on all its characters, as it would be without the repeat
    And each span leaves one usage line naming how many texts it held, and every held text is counted
    And a span whose every text is held leaves its line marked held, with nothing sent

  @unit
  Scenario: A held text is reused only in the same scope and for ten minutes
    Given a process holds the model's clearing of a 2,500-character text
    When the same text comes from another organisation, at another level, with other entities or another spared flag
    Then it is sent to the model again
    And after ten minutes, or once 256 newer texts are held, it is sent again too
    And a text under 2,000 characters is never held

  @regression
  Scenario: A span whose every text is held is priced with no model call
    Given a process holds the model's clearing of every text of a span
    When the span comes again
    Then it is priced on all its characters with no model call

  @regression
  Scenario: A text cut only because its span was long is not reused where it would go whole
    Given a 5,500-character text that was cut into pieces beside another long text
    When the same text comes back alone, short enough for one call
    Then the model is sent it again in one call, never served the cut answer

  @regression
  Scenario: A long escaped JSON message list splits and every piece is placed
    Given a span whose text is an OpenTelemetry message list of 20,000 characters with escaped quotes and newlines
    When the batch splits
    Then every cut piece is placed by its offsets, since a cut through the list never reads as JSON
    And the model's escapes are left as they are in the stored text

  @unit
  Scenario: A piece whose findings do not rebuild the model's own masked piece fails the step
    Given a split batch whose piece the model answers with findings that do not rebuild its own masked text
    Then the step fails with the reason unplaceable
    And a piece with an emoji before a name still places the name's mask on the name

  @unit
  Scenario: One failed split call fails the whole span and nothing is stored unmasked
    Given a split batch with two calls in flight
    When one call fails, times out or is throttled while the other is still running
    Then the step fails without waiting for the other call
    And no answer of the other call is used
    And a call the model refuses (not configured, a result missing or failed) counts as failed

  @unit
  Scenario: A long batch waits for split slots until the step's deadline
    Given a process whose split slots are all taken by other spans and evaluator checks
    When a split batch arrives
    Then its calls wait in the slot queue and are sent as slots free
    And at most six calls of the process are in flight at once
    And a batch still waiting when the step's five-minute deadline passes fails with the reason timeout, the breaker untouched
    And a full slot queue fails the batch with the reason busy

  @unit
  Scenario: A split call's timeout or throttle never stops short batches reaching the model
    Given a split call that timed out or was throttled
    When a batch of 8,000 characters or less arrives next
    Then the model is called for it
    And the next split batch fails as breaker_open until two minutes have passed, then tries split calls again

  @unit
  Scenario: An aborted split call holds its slot until the model's own deadline has passed
    Given a split call aborted at its time cap
    Then the split slots count that call as in flight until 60 seconds after it started
    And free it at 60 seconds

  @unit
  Scenario: A spared text in a split span keeps its names and places but still masks an IBAN they overlap
    Given a split batch whose text is a model, provider or tool name, spared from name and place findings
    When a higher-scoring name finding overlaps an IBAN in one of its pieces
    Then every character of the IBAN is masked, shared ones included, and only the name's characters outside it stay

  @unit
  Scenario: A split span's usage line counts its calls
    Given a split batch the model answers in several calls
    Then one usage log line records the texts, the characters, the findings, the outcome ok and the number of split calls it was sent

  @unit
  Scenario: Split calls go to the model's one endpoint, each naming its context
    Given an organization on the PII redaction model
    When a strict batch of 8,000 characters and one of 20,000 characters are analysed
    Then both reach the model through the one channel PII_REDACTION_MODEL_ENDPOINT configures, a Lambda function or an HTTP address
    And the short batch's call names the context single and each call of the long batch names the context split
    And no second model setting exists

  @unit
  Scenario: One setting names the model by Lambda ARN or by address
    Given PII_REDACTION_MODEL_ENDPOINT is set
    When its value starts with "arn:"
    Then the model is invoked as that Lambda function, in the region the ARN names
    And an ARN that is not a Lambda function ARN leaves the model unconfigured
    When its value is anything else
    Then the model is called over HTTP at that address

  @unit
  Scenario: Each PII redaction model call leaves one usage log line
    Given an organization on the PII redaction model
    When a strict batch is answered by the model
    Then one log line records the organization, the project, the number of texts, the total characters, the spans found, the outcome ok and the duration
    And the line holds no text, no finding value and no error message
    And a model call is counted, timed and its outcome recorded under the model's own labels
