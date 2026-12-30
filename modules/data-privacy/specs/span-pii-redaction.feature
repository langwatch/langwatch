Feature: Redacting personal data out of a span at ingestion

  Every span a customer sends is scrubbed once, at the door, and the original
  is never stored. That makes redaction the only chance to get it right: a
  detail this pass misses is in ClickHouse for the retention period, and a
  detail it removes cannot be recovered by anyone, support included.

  Two passes run, in this order. The NATIVE floor runs in process with no
  external call — the secrets scrubber and the pattern-and-checksum
  recognizers for the nineteen identifiers a regex can prove (emails, phones,
  cards, IBANs, national IDs). The STRICT escalation then sends what is left
  to an analysis service for the two things a regex cannot decide, names and
  locations. Running the floor first is what makes the escalation optional:
  an unreachable analysis service downgrades strict to essential and stamps
  the span, instead of storing it unredacted.

  This pass is moving out of the application ahead of the trace conversion, so
  for now two copies of it exist and neither compiles against the other. What
  they agree about is a data-protection contract between two processes writing
  into the same store, and drift in it is silent in the worst direction:
  nothing in a stored span records which identifiers were searched for, so a
  span scanned for eighteen of them and a span scanned for nineteen are the
  same row.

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
  Scenario: Text inside a list or an object attribute is scrubbed like a text attribute
    Given a scope whose resolved policy names the essential PII level
    When a process redacts a span whose attributes, event attributes, link attributes and resource attributes hold lists and objects
    Then every text inside them, at any depth, goes through the rules a text attribute gets, under the name of the entry that holds it
    And numbers, booleans and the shape of the value are stored as sent

  @unit
  Scenario: An attribute whose name means a secret is masked whole when its value is a list or an object
    Given a scope that redacts secrets
    When a process redacts a span whose authorization attribute is a list or an object
    Then the whole value is replaced by the secret marker, as a text authorization attribute is
    And inside an object, every text below an entry whose name means a secret is masked

  @unit
  Scenario: A list or an object with nothing to mask is stored as sent
    Given a scope whose resolved policy names the essential PII level
    When a process redacts a span whose list and object values hold nothing to mask
    Then each value is stored exactly as it arrived

  @unit
  Scenario: A value nested too deep to walk is masked, never stored or sent unscanned
    Given a scope whose resolved policy names the essential or the strict PII level
    When a process redacts a list nested deeper than the walk follows, 64 lists and objects
    Then the part past the limit is replaced by the secret marker, whatever it holds
    And none of it is sent to the analysis service

  @unit
  Scenario: The strict level reads text inside lists and objects
    Given a scope whose resolved policy names the strict PII level
    When a process redacts a span whose conversation is sent as a list
    Then the analysis service receives the text inside the list
    And its answer is written back in the list, in place

  @unit
  Scenario: Under a field rule or a skipped category, text inside lists keeps the floor only
    Given a scope whose resolved Strict policy skips the "system" category
    When a process redacts a span whose system instructions and conversation are sent as lists
    Then no text inside those lists is sent to the model, since the field and role rules read JSON text
    And the native floor still scrubs them

  @unit
  Scenario: Text inside lists reaches the model only after the in-process floor
    Given a tenant whose policy cannot be read, so the in-process floor does not run
    When a process redacts a span at the strict level whose attributes hold lists and objects
    Then no text inside those lists or objects is sent to the analysis service

  @unit
  Scenario: The strict level runs the floor first and escalates for the rest
    Given a scope whose resolved policy names the strict PII level
    When a process redacts a span carrying both a name and an email address
    Then the analysis service receives text whose email address is already redacted
    And the name it returns is applied to the span

  @unit
  Scenario: A policy with exceptions narrows what leaves the process
    Given a scope whose resolved policy names the strict PII level and carries do-not-redact exceptions
    When a process redacts a span
    Then the analysis call asks only for the identifiers the native engine cannot detect

  @unit
  Scenario: A custom level sends only the identifiers it selected and the native engine cannot detect
    Given a scope whose resolved policy names a custom selection of identifiers
    When a process redacts a span
    Then the native engine handles the selections it can
    And the analysis service is asked only for the remaining selections
    And a selection the native engine covers entirely makes no external call

  @unit
  Scenario: The analysis request turns off every identifier the call did not ask for
    Given a custom selection whose only analysis-service identifier is person names
    When the batch is sent to the analysis service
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
    Then the analysis service is called

  @unit
  Scenario: An unavailable analysis service marks the span rather than hiding the gap
    Given a scope whose resolved policy names the strict PII level
    And an operator went back to Presidio, which cannot be reached
    When a process redacts a span outside production
    Then the native floor still scrubbed the pattern-based identifiers
    And the span carries the marker that says the deep redaction did not complete
    And redacting the same span again does not stamp the marker twice

  @unit
  Scenario: Production refuses a span it could not fully scrub
    Given a scope whose resolved policy names the strict PII level
    And an operator went back to Presidio, which cannot be reached
    When a production process redacts a span
    Then the span is refused rather than stored
    And it is refused too when the check inside the process fails

  @unit
  Scenario: The model answers a strict span where no Presidio is set up
    Given a self-hosted deployment that names the PII redaction model and no LANGEVALS_ENDPOINT
    When a production process redacts a strict span
    Then the model's findings are masked
    And the span carries no incomplete marker

  # How the check in the process finds names and places: pii-local-names.feature.
  @unit
  Scenario: A strict span the model does not take is checked in the process
    Given a deployment that names LANGEVALS_ENDPOINT and no PII redaction model
    When a production process redacts a strict span
    Then the names and places that check finds are masked, and the pattern-based identifiers too
    And the span carries no incomplete marker, as its names were checked
    And neither langevals nor Google DLP is called

  @unit
  Scenario: A strict span is checked in the process when the model does not answer
    Given a deployment that names the PII redaction model, which is down
    When a production process redacts a strict span
    Then the names that check finds are masked
    And the span carries no incomplete marker

  # The way back while the check in the process is new.
  @unit
  Scenario: An operator can go back to Presidio
    Given ops_pii_presidio_fallback_enabled is on and the deployment has Presidio
    When a strict batch the model did not take is analysed
    Then Presidio answers it, then Google DLP when Presidio fails
    And with the flag off, unreadable, or no Presidio set up, the process checks the batch

  @unit
  Scenario: Strict analysis switched off marks the span
    Given a deployment whose switch for strict analysis is off, Presidio set up or not
    When a process redacts a strict span
    Then no service and no check in the process reads it
    And the span carries the marker, as its names were stored as sent
    And an essential span, which was never asked for names, carries none
    And the marker replaces one the sender put there that is not text

  @unit
  Scenario: A span whose rule could not be read is marked
    Given a project whose rule cannot be read, checked in the process
    When a process redacts a span at the essential level
    Then the span carries the marker, as the rule may have asked for names

  @unit
  Scenario: The check in the process keeps what is not a name or must not be hidden
    Given a deployment without the model or Presidio
    Then a text that is only a span type or an HTTP method, such as CHAIN or POST, is stored as sent
    And a finding a do-not-redact exception matches whole is stored as sent, also when written with escapes
    And JSON text stays valid JSON
    And a custom rule with only places leaves people as sent

  @unit
  Scenario: Presidio counts as not set up when LANGWATCH_ENABLE_PRESIDIO is an off word
    Then 0, false, no and off, in any case, leave Presidio without an endpoint
    And an unset or empty value, and any other word, keep the one LANGEVALS_ENDPOINT names

  @unit
  Scenario: A pass without the native floor masks its identifiers in the local check too
    Given a deployment without the model or Presidio, whose native floor is turned off
    When a process redacts a span at the essential level
    Then its email address is masked
    And the span carries no incomplete marker, as no name was asked for

  @unit
  Scenario: Log records and metric points are checked in the process the same way
    Given a deployment without the model or Presidio
    When a process redacts a strict log record and a strict metric point
    Then the names that check finds are masked
    And a name it misses is stored as sent, with no marker, as only spans carry one

  @unit
  Scenario: Nothing resolvable falls back to the analysis-service path unchanged
    Given a span whose scope has no resolvable policy
    When a process redacts it
    Then the analysis-service path runs at the level the ingestion call asked for

  @unit
  Scenario: The kill switch sends every span down the analysis-service path
    Given a deployment with the native enforcement kill switch set
    When a process redacts a span
    Then the native floor does not run
    And the analysis-service path runs

  # Trace processing never refuses a span for its size: the first 1,000,000
  # characters of a span, log record or metric point go to the Strict pass, and
  # whatever is past that is replaced by the truncation marker, never stored raw.
  @unit
  Scenario: A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated
    Given a strict span whose string values hold more than 1,000,000 characters in all
    When a process redacts it
    Then the first 1,000,000 characters are sent for analysis and stored redacted
    And the value that crosses the limit is stored as its redacted head followed by the truncation marker
    And every value after it is stored as the truncation marker alone
    And no character past the limit is stored as it was

  @unit
  Scenario: A process that injected no usable limit uses 1,000,000 characters
    Given a process that injected no usable per-span limit
    When it redacts a span whose text exactly fills 1,000,000 characters
    Then the span is analysed whole
    And a span one character larger is stored with the truncation marker in place of its last character

  @unit
  Scenario: The span budget never splits a surrogate pair
    Given a value whose 1,000,000th character is the first half of a surrogate pair
    When a process redacts the span
    Then the pair stays out of what is sent, and is replaced by the truncation marker
    And every value after it is stored as the truncation marker alone, even one of a single character

  @unit
  Scenario: Log records and metric points are truncated the same way
    Given a strict log record or metric point whose values hold more than 1,000,000 characters
    When a process redacts it
    Then the first 1,000,000 characters are redacted and the rest is replaced by the truncation marker

  @unit
  Scenario: A large batch reaches Presidio in requests of bounded size
    Given a strict batch the PII model did not clear, holding more than 400,000 characters
    When Presidio analyses it
    Then no request with several texts carries more than 400,000 characters
    And every text gets its own result, in order

  # One pass reads 250,000 characters.
  @unit
  Scenario: A value longer than one analysis pass is scanned in several
    Given a span carrying one value longer than a single analysis pass reads
    When a process redacts it
    Then every part of the value is analysed and written back in order

  @unit
  Scenario: A pass ends at the best separator before its limit
    Given a text whose 250,000th character falls inside an email address or a name
    And a quote, a comma or the end of a sentence comes before it
    When the text is cut into passes
    Then the cut falls before the address or the name

  @unit
  Scenario: A batch answered with the wrong number of results is refused
    Given an analysis service that answers with fewer results than it was asked about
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
    And the analyzer list is the application's Presidio list, in its order
    And the two sides are disjoint and together cover the whole analyzer list
    And every identifier either engine detects can be named by a redaction marker

  @unit
  Scenario: The settings picker offers each identifier under the level that detects it
    Given the two label maps the custom picker renders
    Then the essential map is exactly the native engine's list
    And the strict-added map is exactly the identifiers only the analysis service detects
    And the Brazilian CPF is offered as essential, being the one native-only identifier

  @unit
  Scenario: The analysis request is the one the service expects
    Given a process that composed the analysis transport from its configuration
    When it sends a batch
    Then the analysis service is asked to detect the level's entity list for the batch
    And every text is sent whole, with none of it left unscanned
    And the analyzer's angle-bracket markers are normalized to the platform's brackets

  @unit
  Scenario: The DLP fallback refuses by name when it is unavailable
    Given a deployment with Google DLP turned off or uncredentialed
    When the fallback is reached
    Then it refuses naming the variable that would enable it

  @unit
  Scenario: The DLP fallback masks a finding and honours an exception
    Given a credentialed Google DLP fallback
    When it inspects text carrying a finding
    Then the finding's range is replaced
    And a finding a policy exception covers entirely is left as it was

  @unit
  Scenario: An operator can see the analysis calls from either process
    Given the analysis metrics this process pushes
    Then they carry the application's three series names
    And each call, duration and outcome is counted under the application's labels

  @unit
  Scenario: The marker for an incomplete strict pass is the one the read path looks for
    Given the marker a partly-completed strict pass leaves behind
    Then it is the attribute name the application stamps

  @unit
  Scenario: The four privacy variables are read the way the application reads them
    Given a process resolving its configuration
    Then redaction is on without any variable being set
    And the native floor is turned off only by the application's own spelling
    And the DLP kill switch is carried as the deployment wrote it

  @unit
  Scenario: The privacy graph builds end to end from what the process already holds
    Given the booted data-privacy module with no analysis service named
    When a peer asks it to redact a span carrying an email address
    Then the span comes back scrubbed by the native floor

  @unit
  Scenario: A peer redacts a span through the data-privacy API
    Given a span whose input carries an email address
    When a peer hands it to the data-privacy API's span redaction at the essential level
    Then the address is redacted in place

  @unit
  Scenario: Whether the analysis service is configured is asked once
    Given a process whose configuration names the analysis service's endpoint
    When the redaction pass asks whether the analysis service is configured
    Then it asks the analysis service with an empty batch that sends nothing
    And it asks again only after an answer failed

  # The PII redaction model: a second analysis service on Presidio's own
  # exchange, for allowlisted organizations only. It never weakens today's path:
  # anything other than a clean answer goes to the fallback. "The fallback" below is the check in
  # the process, or, where an operator went back to Presidio, Presidio and then Google DLP.

  @unit
  Scenario: An allowlisted organization's strict analysis goes to the PII redaction model
    Given a deployment that names the PII redaction model
    And the project's organization is allowlisted for it
    When a strict batch is analysed
    Then the model answers it and Presidio is not called

  @unit
  Scenario: Only a batch whose effective PII level is strict reaches the PII redaction model
    Given a deployment that names the PII redaction model
    And the project's organization is allowlisted for it
    When a batch whose request level is STRICT is analysed
    Then the model answers it when the project's resolved policy is strict, for spans and log records alike
    And the model answers it when the resolved policy is essential, which the STRICT request raises to strict
    And the fallback answers it when the resolved policy is custom, even with every analysis-service entity selected
    And the fallback answers it when the project's policy could not be loaded
    And in both of those cases the model is not called
    And for a custom policy the flag is not read and nothing is counted
    And a policy that could not be loaded is counted with the reason level_unresolved, only when the project has the model flag on
    And that count never delays the batch, never logs and never takes the once-a-minute usage line

  @unit
  Scenario: An organization not allowlisted is checked in the process
    Given a deployment that names the PII redaction model
    And the project's organization is not allowlisted for it
    When a strict batch is analysed
    Then the process checks it and the model is not called
    And a span redacted through the whole module never invokes the model's Lambda

  # Self-hosted, the model comes with the Enterprise licence and has no usage price. Routing
  # follows the organization's active plan. Unlike SSO, an expired licence does not keep the
  # model: entitlement resolves it to the baseline plan, so the batch stays on the fallback.

  @unit
  Scenario: A self-hosted organization without an Enterprise licence keeps the fallback path
    Given a self-hosted deployment that names the PII redaction model, with its flag forced on
    And the organization's active plan is not Enterprise
    When a strict batch is analysed
    Then the fallback answers it and the model is not called
    And the batch is counted with the reason not_licensed
    And the organization logs one usage line a minute at most, not one per batch
    And nothing is priced

  @unit
  Scenario: A self-hosted organization with an Enterprise licence goes to the PII redaction model
    Given a self-hosted deployment that names the PII redaction model, with its flag forced on
    And the organization's active plan is Enterprise
    When a strict batch is analysed
    Then the model answers it and Presidio is not called

  @unit
  Scenario: A self-hosted organization whose Enterprise licence expired keeps the fallback path
    Given a self-hosted deployment that names the PII redaction model, with its flag forced on
    And the organization's Enterprise licence has expired, so its active plan is the baseline plan
    When a strict batch is analysed
    Then the fallback answers it and the model is not called
    And the batch is counted with the reason not_licensed

  @unit
  Scenario: A self-hosted organization's plan is read once a minute
    Given a self-hosted deployment that names the PII redaction model, with its flag forced on
    When several strict batches of one organization are analysed within a minute
    Then the organization's plan is read once
    And a plan that cannot be read sends the batch to the fallback with the reason routing_error

  @unit
  Scenario: LangWatch Cloud routes the model without reading the plan
    Given a LangWatch Cloud deployment that names the PII redaction model
    And the organization is allowlisted for it, on a plan other than Enterprise
    When a strict batch is analysed
    Then the model answers it and the plan is not read

  # On LangWatch Cloud a priced organization reaches the model only once an organization admin
  # accepted its price (ADR-201 decision 15). An organization on Strict without a recorded
  # acceptance, including one that confirmed the price before this change, keeps rule-based
  # detection at no charge until an organization admin accepts again, however Strict
  # was set. The free list needs no acceptance, and self-hosted never reads either.

  @unit
  Scenario: A Strict organization that never accepted the price stays on the fallback, unbilled
    Given a LangWatch Cloud deployment that names the PII redaction model
    And the organization is allowlisted for it, not on the free list, with no recorded acceptance of its price
    And a price it confirmed before this change left no acceptance on record
    When a strict batch is analysed
    Then the fallback answers it and the model is not called
    And the batch is counted with the reason not_accepted
    And the organization logs one usage line a minute at most, not one per batch
    And nothing is priced

  @unit
  Scenario: Strict set through the API, project settings or a rule stays on the check in the process until the price is accepted
    Given a LangWatch Cloud organization with the model flag on, not on the free list, that never accepted the price
    When its project is set to Strict through project settings or the API, or its organization rule is set to Strict
    And the project sends a span
    Then the process checks the span, neither the model nor Presidio is called and nothing is priced

  @unit
  Scenario: An organization that accepted the price goes to the model and is priced
    Given a LangWatch Cloud organization with the model flag on, not on the free list
    And an organization admin accepted the model's price
    When a strict batch is analysed
    Then the model answers it and one priced fact is recorded at the published rate

  @unit
  Scenario: An organization on the free list reaches the model with no acceptance
    Given a LangWatch Cloud organization with the model flag on and on the free list, that never accepted the price
    When a strict batch is analysed
    Then the model answers it and the call is recorded at a price of zero
    And whether the organization accepted the price is not read

  @unit
  Scenario: The free list and the acceptance are read once a minute per organization
    Given a LangWatch Cloud organization with the model flag on
    When several strict batches of the organization are analysed within a minute
    Then its free-list entry and its acceptance are each read once
    And a free list or an acceptance that cannot be read sends the batch to the fallback with the reason routing_error, priced for nobody

  @unit
  Scenario: A free-list change during a model call never prices that call
    Given a LangWatch Cloud organization on the free list when its batch is routed to the model
    When the organization leaves the free list while the model is still answering
    Then the call is recorded at a price of zero, as it was routed
    And the free list is not read again to price it

  @unit
  Scenario: A model failure sends the batch to the fallback, never to unredacted text
    Given an organization allowlisted for the PII redaction model
    When the model refuses, runs out of time, or its routing cannot be decided
    Then the batch is sent to the fallback
    And when an operator went back to Presidio and it fails too, the Google DLP fallback is reached as today

  @unit
  Scenario: A slow model call is aborted at 50 seconds
    Given an organization allowlisted for the PII redaction model
    When the model has not answered after 50 seconds
    Then the model invoke is aborted, not just left running in the background
    And the batch is sent to the fallback, where Presidio gets its own full 60 second timeout
    And a batch of 8,000 characters or less that is not throttled and that neither answers reaches Google DLP after 110 seconds, or 160 when its timeout opened the breaker and was retried
    And a throttled one adds up to two minutes of waits and the time of each refused call

  @unit
  Scenario: Each Presidio request of a batch gets its own 60 seconds
    Given a batch whose text Presidio reads in two requests, one after another
    When each request takes 40 seconds
    Then Presidio answers the whole batch
    And a request that has not answered 60 seconds after it started is stopped, no other is sent, and the batch goes on to the Google DLP fallback

  @unit
  Scenario: A model call that fails is tried once more before the batch goes to the fallback
    Given an organization allowlisted for the PII redaction model
    When the one call of a batch of 8,000 characters or less is refused, or is the third timeout in a row
    Then the model is tried once more with a fresh 50 second budget
    But a timeout before the third in a row is not tried again, so the batch goes to the fallback as timeout
    And a batch the retry answers is priced once and its usage line records retried
    And the retry is the breaker's probe when the failure opened it, so its answer closes the breaker again
    And when the retry fails too, the batch is counted and logged by the first failure's reason
    And its usage line records the retry's own reason as retryOutcome

  @unit
  Scenario: Calls that fail together while the breaker is open are not retried
    Given many single calls of short batches in flight in this process
    When they all time out
    Then only the call whose timeout, the third in a row, opened the breaker is tried once more, as its probe
    And every other call goes to the fallback with its own failure's reason, without a retry

  # ADR-207 v9: a throttle says the model is full right now, not that it is down. It comes back at
  # once, so a short redaction batch waits and is sent again instead of going to the fallback.

  @unit
  Scenario: A throttled short batch waits and is sent again until the model answers it
    Given an organization allowlisted for the PII redaction model
    When the call of a batch of 8,000 characters or less is throttled several times in a row
    Then it is sent again after 1 to 2 seconds, then after waits that double up to 15 to 30 seconds
    And the model answers it once it has room, and Presidio is not called
    And it is priced once, on the answered call's own duration
    And its usage line records retried, and every send after the first is counted as a retry

  @unit
  Scenario: A throttled short batch does not make the next one skip the model
    Given the call of a short batch was throttled and the batch is waiting
    When another short batch is analysed
    Then it is sent to the model at once

  @unit
  Scenario: A short batch throttled for two minutes goes to the fallback as throttled
    Given the model throttles every call
    When a short batch has waited two minutes in all between its calls
    Then it is sent once more, and then goes to the fallback with the reason throttled
    And the next short batch still goes to the model

  @unit
  Scenario: Short batches throttled together are all answered once the model has room
    Given many short batches in flight in this process, all throttled
    When the model has room again
    Then the model answers every one of them and Presidio is not called
    And their waits differ, so they are not all sent again at the same moment

  @unit
  Scenario: A failure after a throttle gets the one retry any batch gets
    Given the call of a short batch was throttled
    When it is sent again and is refused, or times out for the third time in a row
    Then it is tried once more
    And when that try times out or is refused too, the batch goes to the fallback with the reason throttled and the last failure as retryOutcome

  @unit
  Scenario: A throttled short batch that finds the breaker open after its wait goes to the fallback
    Given the call of a short batch was throttled and the batch is waiting
    When other calls time out and open the breaker before the wait ends
    Then the batch is not sent again and goes to the fallback with the reason throttled

  @unit
  Scenario: A throttle on the try after a cool-down neither closes the breaker nor starts a cool-down
    Given the one minute cool-down has passed and one short batch tries the model
    When that try is throttled
    Then the next short batch tries the model alone, without a new cool-down
    And while that one runs, every other goes to the fallback with the reason breaker_open
    And the throttled batch waits before it asks again

  @unit
  Scenario: A throttle on the retry after a timeout keeps the cool-down as the timeout opened it
    Given a short batch timed out, the third timeout in a row, which opened the breaker, and its retry is throttled
    When the batch has waited and is sent again as the same probe
    Then every other short batch goes to the fallback with the reason breaker_open until then
    And no other batch tries the model while that send runs, even past the cool-down
    And its answer closes the breaker
    But when it is never answered, another batch tries the model a minute after the timeout

  @unit
  Scenario: Long and short batches that need more calls than the model runs at once
    Given processes that clear long spans and short batches over one model
    And together they ask for more calls than its concurrency, so it throttles the rest
    And the model has room for each short batch before its two minutes of waits are used up
    When they run until every batch is cleared
    Then the model answers every short batch and none goes to the fallback
    And each short batch is priced once
    And a long span goes to the fallback for its throttles only at its 15 minutes, never sooner
    And one goes sooner only when it is shed as busy before any call, as the spans before it leave it no time

  @unit
  Scenario: A burst of long spans beside short batches is answered by a full model
    Given processes that clear long spans and short batches over one model
    And a burst of long spans asks for more calls than its concurrency, so it throttles the rest
    And the model has room for each short batch before its two minutes of waits are used up
    When the model could clear them all within 15 minutes
    Then the model answers every long span and every short batch, and none goes to the fallback
    And each one is priced once

  @unit
  Scenario: A batch that is too long, unplaceable or met by an open breaker is not retried
    Given an organization allowlisted for the PII redaction model
    When a batch goes to the fallback as too_long or unplaceable, or a short one as breaker_open
    Then the model is not tried again for it
    And the try after a one minute cool-down is not retried when it times out or is refused

  @unit
  Scenario: A model that times out three times in a row is skipped for a minute
    Given an organization allowlisted for the PII redaction model
    When model calls in this process time out three times in a row, with no answer between them
    Then for the next minute every routed batch of 8,000 characters or less with lines still to send goes straight to the fallback without calling the model
    And each such batch logs its usage line and is counted with the reason breaker_open
    And a timeout before the third goes to the fallback as timeout without a retry and does not skip the model
    And an answer after one or two timeouts starts the count again
    And after a minute one batch tries the model while the others still go to the fallback
    And when that try answers, every batch goes to the model again
    And when that try times out too, the model is skipped for another minute
    And a throttle, a refusal or a bad answer does not skip the model
    And a batch that set off before the timeout and answers late does not end the cool-down

  @unit
  Scenario: A batch whose every line is held is cleared from the kept answers while the breaker is open
    Given the model is skipped for a minute after three timeouts in a row
    And every line of a batch has a kept answer
    When that batch is cleared
    Then it is cleared from the kept answers as held, with no call to the model or to the fallback

  @unit
  Scenario: A deployment that names no model behaves exactly as today
    Given PII_REDACTION_MODEL_ENDPOINT is not set
    When a strict batch is analysed
    Then the fallback answers it
    And neither the flag nor the project's organization is read
    And a span redacted through the whole module sends no request to any model

  @unit
  Scenario: The model's Lambda answer is read through the Web Adapter prelude
    Given the model reached through its Lambda alias
    When a batch is sent
    Then the invoke is an HTTP event for the Presidio route
    And only a framed 2xx answer with one result per text is accepted
    And a missing prelude, a non-2xx status, a function error or a truncated answer is refused

  @unit
  Scenario: A long batch skips the model and goes to the fallback
    Given an organization allowlisted for the PII redaction model, with splitting off
    When a strict batch holds more than 8,000 characters in all its texts
    Then the fallback answers it and the model is not called
    And a batch of many short texts counts the same as one long text
    And its usage line records the outcome too_long

  # ADR-207: a long Strict span split across model calls by the caller.

  @unit
  Scenario: With splitting on, a long batch is split across model calls and masked where the model found it
    Given an organization allowlisted for the PII redaction model, with splitting on
    When a strict batch holds more than 8,000 characters in all its texts
    Then every split call to the model carries at most 4,000 characters, but for a whole text of 4,001 to 8,000 characters in a call of its own
    And a text over 8,000 characters is cut at whitespace into pieces, each repeating at least the last 200 characters of the one before it
    And a piece that would be under 2,000 characters is cut inside a word instead, the overlap covering that cut
    And only after a whitespace run longer than 800 characters may the next piece repeat less, as no value spans it
    And texts of 4,000 characters or less are packed whole into calls
    And a text of 4,001 to 8,000 characters is sent whole in a call of its own
    And every finding is masked on the characters the model found it on
    And Presidio is not called

  @unit
  Scenario: With splitting on, only the 8,000 character limit routes a batch, to one call or to split calls
    Given an organization allowlisted for the PII redaction model, with splitting on
    When a strict batch holds 8,000, 8,001, 32,001 or 1,000,000 characters, counted after Essential masking as today
    Then 8,000 goes to the model in one call and every longer one is split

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

  # ADR-207 v15: a cut inside a run with no whitespace repeats 500 characters, so a long token
  # or minified JSON value across the cut is seen whole.

  @unit
  Scenario: A whitespace-free value across a hard cut is masked whole
    Given a split batch with no whitespace near a cut, and a long token or minified JSON value holding an address across it
    When the model finds the value only in a piece that holds it whole
    Then one piece holds any such value of up to 501 UTF-16 units
    And where a next piece, after a hard cut or a cut at whitespace, would be one the model could reshape, it starts up to 8 units later, 200 back staying only as a defensive guard
    And the value is masked, every piece stays within 4,000 characters, and no cut repeats less than 200 characters unless its start moved for placement
    And the same holds for a long line with no answer kept, cut on its own beside lines already answered
    And 1,000,000 characters with no whitespace take 286 pieces where 264 were before, and whitespace-free records of 2,000 to 20,000 take at most 1.2 times the pieces

  # ADR-207 decision 7: the model masks a found name everywhere in a text it reads whole; the
  # caller does the same across the pieces of a text it cut.

  @unit
  Scenario: A name found in one piece is masked in every other piece of its text
    Given a split batch whose text names "Ana Silva" in its first piece
    And a bare "Ana" far behind it that the model does not report, right after an escaped line break
    When the batch is cleared
    Then both are masked as persons
    And "Banana" and "ana" in that text, and "Ana" in another text of the batch, stay as they were

  @unit
  Scenario: The name rule across pieces answers as the model's own name rule does
    Given the cases the model's own tests hold its name rule to
    Then a cased name is matched by whole word and an uncased one by its characters
    And a name written as "Last, First" is one name, unless another finding is on its other half
    And stop words, lower case words, words under three letters and words with digits are never searched
    And hyphens, apostrophes and characters outside the basic plane are read as the model reads them

  @unit
  Scenario: A surname written first is masked whole after the model's name rule
    Given a surname of several words, or one with a hyphen or an apostrophe, before a comma and a first name
    And the model found the first name alone, or with only the word next to the comma
    When the text is cleared or evaluated, whole or cut into pieces
    Then the whole surname and the name after it are masked as one person, in capitals or not
    And one plain surname, a role, a heading, a closing line or another person before the comma is left as the model answered it

  @unit
  Scenario: A single evaluated text with a whole surname added gets a masked text that matches its findings
    Given an uncut evaluator text whose answer joined only "KWAST, Gerben" of "VAN DER KWAST, Gerben"
    When it is evaluated
    Then the findings hold "VAN DER KWAST, Gerben" and the masked text masks it

  @unit
  Scenario: Escaped line breaks are read as the model reads them when names are searched
    Given a cut piece of escaped JSON, where a name follows "\n", "\t", "\r" or their longer forms
    Then the escape is read as the character it stands for, at the same offsets

  @unit
  Scenario: A name split from its other half by a cut is masked whole
    Given a text with "Moreau, Lucie" where the piece that found "Lucie" starts after "Moreau"
    Then "Moreau, Lucie" is masked as one person
    And it is not where another finding is on "Moreau"

  @unit
  Scenario: A word beside a name is spread only while the model may have found it as a name
    Given the model joined a name with the capitalised word across its comma, as in "Great, Ana"
    When the word also stands unmasked in the same piece
    Then the word is not masked in the rest of the text and the name is
    But with nothing to tell which of the two was found, both are masked

  @unit
  Scenario: A cut inside a name without letter case does not spread part of it
    Given a text without spaces cut inside a Chinese name
    When one piece finds the part before the cut and the next finds the whole name
    Then the whole name is masked everywhere and the part alone is not

  @unit
  Scenario: A cut inside a word of a name does not spread part of the word
    Given a text without spaces cut inside "Maria", where one piece finds "Mar" and the next "Maria"
    Then "Maria" is masked everywhere and a bare "Mar" is not
    But a "Mar" the first piece also found elsewhere is a name of its own and is masked everywhere

  @unit
  Scenario: A name on another finding's characters is labelled as one unsplit call labels it
    Given a name of one piece that stands inside another finding of a later piece
    Then the two are masked once over the widest range
    And the higher score names it, and on equal scores the one that starts and then ends first

  @unit
  Scenario: A name added across pieces counts in the usage line, and a spared text counts none
    Given a split batch whose text names a person in one piece and stands bare in another
    Then the usage line counts every masked range, the added one included
    And a text spared from name and place findings has no name added, masked or counted

  @unit
  Scenario: No length sends a batch to the fallback where splitting is on
    Given an organization allowlisted for the PII redaction model, with splitting on
    When a strict batch holds the 1,000,000 characters a record may send at most
    Then every character of it reaches the model and every planted value is masked
    And Presidio is not called

  @unit
  Scenario: A long batch of only whitespace is cleared without a call
    Given a split batch whose one text is 9,000 spaces
    Then it is cleared as it was, with no call, no Presidio and no spend
    And the same batch sent again in another span is not priced either
    And a text of only whitespace beside other texts in a split batch is not sent, but the span is priced on all its characters

  @regression
  Scenario: A piece the model could reshape sends the whole span to the fallback
    Given a split batch
    When one of its pieces holds a backslash and reads as JSON on its own, NaN and Infinity included
    Then the fallback answers the whole batch and no piece's findings are used
    And a piece is never cut to start or end on a character the model trims, U+0085 included

  @regression
  Scenario: A long text sent again is cleared from the first answer, not sent to the model again
    Given an organization on the PII redaction model
    And a span whose texts are a 3,000-character system prompt and a short user message
    When a second span within a day carries the same system prompt and a new message
    Then the model is sent only the new message
    And the system prompt is cleared as the model cleared it the first time
    And each span is priced on all its characters, as it would be without the repeat
    And each span leaves one usage line naming how many texts it held, and every held text is counted
    And a span whose every text is held leaves its line marked held, with nothing sent

  @regression
  Scenario: The whole span passes the size limits before held texts are left out
    Given the model's answers for some of a span's texts are kept
    When the whole span is over 8,000 characters with splitting off
    Then the span goes to the fallback and is priced for nobody, as it would with nothing held
    And a span whose every text is held is priced on all its characters with no model call
    And so is a span whose only text not held is whitespace

  @regression
  Scenario: A long text in a split span is sent whole, so it is cleared once and reused
    Given ten spans of 30,000 characters, each a 6,000-character system prompt and new text
    When they come within a day
    Then the system prompt is sent to the model once, whole, in a call of its own
    And every span's system prompt is masked exactly as one call of the system prompt alone masks it
    And each span is priced on all its 30,000 characters

  @regression
  Scenario: A long escaped JSON message list splits and every piece is placed
    Given a span whose text is an OpenTelemetry message list of 20,000 characters with escaped quotes and newlines
    When the batch splits
    Then every cut piece is placed by its offsets, since a cut through the list never reads as JSON
    And the model's escapes are left as they are in the stored text

  @unit
  Scenario: A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback
    Given a split batch whose piece the model answers with findings that do not rebuild its own masked text
    Then the fallback answers the whole batch
    And a piece with an emoji before a name still places the name's mask on the name

  @unit
  Scenario: A failed piece is tried again on its own and the answered pieces are kept
    Given a split batch
    When one piece's call times out or is refused, up to twice
    Then only that piece is sent again and no answered piece is sent twice
    And the batch is answered by the model and priced once
    And its usage line records retried, and each retry is counted

  # ADR-207 v9: as for a short batch, a throttle says the model is full right now, not that it is down.

  @unit
  Scenario: A throttled piece waits for room and uses up none of its tries
    Given a split batch
    When one piece's call is throttled more than three times
    Then it is sent again after 1 to 2 seconds, then after waits that double up to 15 to 30 seconds
    And it holds no split slot while it waits
    And no answered piece is sent twice
    And the batch is answered by the model and priced once, and Presidio is not called

  @unit
  Scenario: Only a piece's timeouts and refusals count towards its three tries
    Given a split batch whose piece is throttled between its other failures
    When the piece times out or is refused twice and is then answered
    Then the batch is answered by the model
    But when it times out or is refused a third time, the batch goes to the fallback

  @unit
  Scenario: A long batch still throttled at its 15 minutes goes to the fallback as throttled
    Given a model that throttles every split call
    When the 15 minutes of a split batch pass
    Then the fallback answers the whole batch and nothing is priced
    And its usage line records the outcome throttled, also when the split breaker holds the throttled piece or it queues for a slot

  @unit
  Scenario: A piece that fails three times sends the whole span to the fallback and nothing is stored unmasked
    Given a split batch with other calls in flight
    When one piece times out or is refused on its third try
    Then the fallback's answer for the whole batch is returned without waiting for the other calls
    And no answer of the other calls is used
    And its usage line records the piece's first failure as the outcome and its last as retryOutcome
    And a call the model refuses (not configured, a result missing or failed) counts as failed

  @unit
  Scenario: A long batch waits for a split slot and reaches the model
    Given a process whose split slots are all taken by other spans
    When a split batch arrives and a slot is freed ten minutes later
    Then the batch takes that slot and the model answers it
    And its usage line records the outcome ok and the wait is counted once

  @unit
  Scenario: A long batch that gets no split slot within 15 minutes goes to the fallback as busy
    Given a process whose split slots are all taken by other spans
    When a split batch arrives and no slot is freed within 15 minutes
    Then the fallback answers it and the model is sent nothing
    And its usage line records the outcome busy
    And it no longer waits for a slot

  # Staff read how long calls wait for a slot from pii_redaction_model_slot_wait_milliseconds.
  # It records the wait of every call that queues for a slot, 0 ms when one was free, by context
  # and outcome only. A call refused before it queues (open breaker, full queue) records nothing.

  @unit
  Scenario: Each split or check call records how long it queued for a slot
    Given a process whose split slots are all taken by other spans
    When a split batch arrives and a slot is freed ten minutes later
    Then one wait of ten minutes is recorded for the context split with the outcome granted
    And a call that finds a free slot records a wait of 0 ms with the outcome granted
    And an evaluator check's call records its wait for the context check

  @unit
  Scenario: A wait that ends without a slot still records how long it waited
    Given a process whose split slots are all taken by other spans
    When no slot is freed within the batch's 15 minutes
    Then each of its calls still queued records a wait of 15 minutes for the context split with the outcome timeout
    And a call that leaves the queue as the breaker opens records the outcome abandoned
    And a call refused by a full slot queue records no wait

  @unit
  Scenario: A split span runs up to eight calls at once and waits for a slot again after each one
    Given a process with eight split slots
    Then a span has at most eight calls in flight or waiting, however many pieces it has
    And with two slots at most two of its calls are in flight at once and every piece is sent once

  @unit
  Scenario: Every organization's split spans take the slots oldest first
    Given a split batch of 1,000,000 characters is running on every split slot
    When a split batch of 9,000 characters arrives, of the same organization or another
    Then its calls wait until the first batch's calls are all sent
    And the first batch is answered first, and both by the model

  @unit
  Scenario: A span admitted later never pushes an older one past its deadline
    Given one organization's long split span that only just fits in its 15 minutes, already sending its calls
    When other organizations stream short split spans beside it for ten minutes
    Then the long span is answered by the model within its 15 minutes
    And each short span is either answered within its own 15 minutes or shed as busy with the detail backlog before any call

  @unit
  Scenario: A long span that cannot finish behind the spans before it goes to the fallback before any call
    Given split spans waiting for the slots that take nearly all of a span's 15 minutes at 2.5 ms a character
    When a long span arrives that cannot finish in what is left of its own 15 minutes
    Then the fallback answers it at once and the model is sent none of its calls
    And it is counted and logged as busy with the detail backlog, and nothing is priced
    And a span that can still finish is admitted beside it

  @unit
  Scenario: A failed piece's retry keeps its span's place ahead of newer spans
    Given an older split span and a newer one waiting for the slots
    When a piece of the older span is refused, or never answered and cut at its time cap
    Then its retry is sent before the newer span's waiting calls
    And its call's slot counts as taken until the model's own deadline has passed, so no call waits behind a held slot
    But when it is throttled, its wait lets one newer call go, and its retry goes first after the wait

  @unit
  Scenario: Every turn of a span comes back when it ends at its deadline or for an open breaker
    Given a split span whose calls are never answered until it ends
    When a span arrives after it ended and every slot it held came free
    Then the new span runs eight calls at once and is answered

  @unit
  Scenario: One organization's spans leave each other organization on the slots its spans and a reserve
    Given other organizations have split spans on the process's slots, running or waiting
    When one organization's next split span would leave one that holds less no room to catch up with it: what each holds and a reserve of up to 100,000 characters as sent, the reserves together at most half the backlog
    Then that span goes to the fallback as busy with the detail backlog, before any call
    But a span that leaves them their room is admitted whenever it fits the backlog, however far past an even share
    And an organization with no span on the slots may admit one span past its room when it fits the backlog
    And with no other organization's span on the slots, one organization may use the whole backlog
    And spans other organizations sent lately that already ended never cap it, so idle slots shed no span that fits
    And many other organizations with one small span each never keep more than half the backlog from it

  @unit
  Scenario: The room kept for an organization can be used by it while another one floods
    Given an organization with spans on the process's slots that has filled all the room the others leave it
    When another organization that holds less sends its next split span, level with it or below and no longer than the reserve kept for it
    Then the model answers that span within its 15 minutes, as nothing is kept for an organization that holds more
    And with many smaller organizations on the slots, each one's next short span is answered, and long ones while the room kept lasts
    And organizations that hold the same may each go ahead by a span, past half the backlog too
    And the spans admitted never add up to more than the backlog

  @unit
  Scenario: A waiting span is shed at its first turn when the spans before it took longer than estimated
    Given a long span admitted behind an older one, on a model slower than 2.5 ms a character
    When its first turn comes
    And the span can no longer finish within what is left of its 15 minutes
    Then it goes to the fallback as busy with the detail backlog before any call
    But a span that sent a call runs on to its own deadline

  @unit
  Scenario: A split span gets 15 minutes for its waits and calls, then goes to the fallback
    Given a split batch whose calls do not all answer within 15 minutes of its arrival
    When the 15 minutes pass
    Then its calls still in flight are aborted and the fallback answers the whole batch
    And its usage line records the outcome timeout

  @unit
  Scenario: A split call's timeout or throttle never stops short batches reaching the model
    Given split calls that timed out or were throttled often enough to open the split breaker
    When a batch of 8,000 characters or less arrives next
    Then the model is called for it

  @unit
  Scenario: The split breaker opens after eight failed calls in a row, not after one slow call
    Given split calls that time out or are throttled
    When seven fail in a row and the eighth is answered
    Then the split breaker stays closed and the count starts again
    And eight failures in a row open it for one minute
    And a call already in flight when it opened does not make the minute longer

  @unit
  Scenario: A long batch that meets an open split breaker waits for the next probe
    Given the split breaker is open
    When a split batch arrives
    Then it sends nothing and holds no slot until the minute has passed
    And then one of its calls goes out as the probe, and once it is answered the others follow at once
    And the model answers the batch, so Presidio is not called
    And a batch still waiting for the breaker at its 15 minutes, none of its pieces throttled, goes to the fallback as breaker_open

  @unit
  Scenario: The split breaker tries a model that is down at most once a minute
    Given a process with long spans, and a model that answers nothing for ten minutes
    When the split breaker has opened
    Then one split call at most goes to the model each minute while the outage lasts
    And a span whose piece timed out three times goes to the fallback as timeout
    And once the model answers again, it answers the spans still waiting and the new ones

  @unit
  Scenario: An aborted split call holds its slot until the model's own deadline has passed
    Given a split call aborted at its 50 second time cap
    Then its piece is sent again without waiting for that slot
    And the split slots count that call as in flight until 60 seconds after it started
    And free it at 60 seconds

  # Simulated: the real services under a fake clock over a fake model, not the real Lambda.

  @unit
  Scenario: Long spans of mixed sizes arriving together are all answered by the model
    Given a model that takes 2.5 ms a character, throttles 2% of its calls and never answers 0.5%
    When long spans of 10,000 to 1,000,000 characters arrive together on one process, beside a stream of short batches
    Then the model answers every one within its 15 minutes and the fallback answers none
    And spans arriving for an hour at 2,700 characters a second are all answered by the model

  @unit
  Scenario: A process given more long text than it can clear sends the rest to the fallback early
    Given the same model
    When long spans arrive for an hour at 5,000 characters a second on one process
    Then the spans it cannot clear within their 15 minutes go to the fallback, each counted
    And most of them as busy with the detail backlog, before any call
    And the few that still run out of time as timeout, or throttled where a piece was throttled and not sent again yet

  @unit
  Scenario: A burst of long spans finishes oldest first, and only the tail goes to the fallback
    Given the same model
    When 20 spans of 300,000 characters and one of 1,000,000 arrive at once on one process
    And, on another process, 29 spans of 100,000 characters arrive at once and one more ten minutes later
    Then the model answers most of them, the oldest first, within their 15 minutes
    And those it cannot clear go to the fallback as busy with the detail backlog, having cost little model time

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
  Scenario: Splitting is on only where the model is a Lambda function and the organization's split flag is on
    Given an organization allowlisted for the PII redaction model
    When the model is reached over HTTP, or the organization's release_pii_redaction_model_split_enabled flag is off
    And a strict batch of 8,001 characters arrives
    Then the fallback answers it as today, with the outcome too_long
    When the flag cannot be read
    Then the fallback answers it as routing_error, with one warning, and nothing is priced
    When the model is reached as a Lambda function and the flag is on
    Then the batch is split

  @unit
  Scenario: Split calls go to the model's one endpoint, each naming its context
    Given an organization allowlisted for the PII redaction model, with splitting on
    When a strict batch of 8,000 characters and one of 20,000 characters are analysed
    Then both reach the model through the one channel PII_REDACTION_MODEL_ENDPOINT configures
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
    Given an organization allowlisted for the PII redaction model
    When a strict batch is routed to the model
    Then one log line records the organization, the project, the number of texts, the total characters, the spans found, the outcome and the duration
    And the outcome is ok, or the fallback reason such as timeout or error
    And the line holds no text, no finding value and no error message
    And each fallback is counted by reason, as is a routing that cannot be decided
    And a routing that cannot be decided is tallied for its organization when the organization was read
    And a model call is counted, timed and its outcome recorded under its own labels, never Presidio's
    And an organization not allowlisted leaves no line

  @unit
  Scenario: A fallback says which refusal it was and how large its batch was
    Given an organization allowlisted for the PII redaction model
    When a routed batch goes to the fallback
    Then the fallback counter labels it with one of four batch sizes: up to 8,000 characters, to 32,000, to 110,000, or more
    And an error is labelled function_error, http_4xx, http_5xx, result_error, malformed, network or other, on the counter and its usage line
    And a 200 answer that is not JSON is malformed, over HTTP and from the Lambda alike
    And an unplaceable split span is labelled pre_json, pre_space, schema, offsets, rebuild or no_masked, on the counter and its usage line
    And the label never holds an error message or a text

  @unit
  Scenario: A trace's spans share one PII model call
    Given an organization routed to the PII redaction model at Strict
    When a coalesced batch of one trace's spans is redacted
    Then the spans go to the model in as few calls as fit 8,000 characters each, in order
    And a span is never cut across two calls, and a span over 8,000 characters goes alone as before
    And each span is priced alone, with the same request id and characters as when it was sent by itself
