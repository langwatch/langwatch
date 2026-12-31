Feature: Every sign-up is screened once, and watch mode records the verdict without refusing anyone
  As the LangWatch team fighting accounts opened in bulk on throwaway and random addresses
  I want every new account screened in layers before it is written
  So that a week of watch data shows what the screening would refuse before it refuses anyone

  # ADR-223. organization's screenSignUp runs beside checkSignUp, once per sign-up, at the last
  # check before each door writes the user: Better Auth's user-create hook (social and SSO),
  # the passkey door after verification, and credential registration on the email door.
  # checkSignUp has already refused throwaway, banned and reserved domains and a second account
  # on one inbox (ADR-221, the address-tag rule). Layers, in order: the let-in list;
  # hard rules (throwaway, reserved and banned domains, recorded for invited addresses); the
  # score from one signal table; then the decision model. SIGN_UP_SCREENING=watch records each
  # verdict as a SignUpScreened fact and the address and name in the attempt store, and refuses
  # nobody; enforce refuses what the score or the model refuses (see the refusals below).
  # Unset, LangWatch Cloud watches and a self-hosted installation is off. The decision
  # model is Jev, asked one category question ("allow" or "refuse") through instant-eval-judge's
  # classify, sent through our own AI gateway on a LangWatch-owned virtual key (ADR-223, the
  # gateway revision), never on JEV_API_KEY, within 2 seconds, in the words
  # of the versioned prompt "screening/account-question" tagged "production" in the project
  # SIGN_UP_SCREENING_PROMPT_PROJECT names. Its probability of refuse reads through two bands:
  # below 0.40 allow, 0.75 or more refuse, unsure between. SIGN_UP_SCREENING_MODEL switches it:
  # off never asks and the score's bands decide; watch asks for every sign-up past the hard rules
  # and records the answer while the bands decide; enforce lets the answer decide, and with no
  # answer (a timeout, a failure, a spent rate, no key, no prompt) the score's bands decide, in
  # enforce as in watch, and the missing answer is recorded on the fact (ADR-223 v18). On LangWatch
  # Cloud with both switches on enforce, a new account the bands would allow is held for review
  # instead when the model was asked and could not answer (ADR-223 v26, scenarios below).
  # Unless a scenario says otherwise, SIGN_UP_SCREENING is "watch" and SIGN_UP_SCREENING_MODEL
  # is "off".

  @unit
  Scenario: A self-hosted installation does not screen unless SIGN_UP_SCREENING turns it on
    Given SIGN_UP_SCREENING is unset on a self-hosted installation
    When "sam@acme.io" signs up
    Then no screening is recorded

  @unit
  Scenario: LangWatch Cloud watches sign-ups when SIGN_UP_SCREENING is unset
    Given SIGN_UP_SCREENING is unset on LangWatch Cloud
    Then the screening mode is "watch"

  # checkSignUp refuses a throwaway domain at the door before any screening; this is the
  # screening's own verdict, which an invited or let-in address still reaches.
  @unit
  Scenario: The screening lets a throwaway address through in watch mode and records that it would be refused
    When the screening is asked about "sam@mailinator.com"
    Then the screening lets the address through
    And the screening records "refuse" decided by "hard_rule" with signal "throwaway_domain"

  @unit
  Scenario: A banned domain stays refused whatever good signs the address carries
    Given an operator banned "spam-one.example"
    And the GitHub account behind the sign-up is three years old with ten public repositories
    When "sam@spam-one.example" signs up through GitHub
    Then the screening records "refuse" decided by "hard_rule" with signal "banned_domain"

  @unit
  Scenario: An address on the let-in list is allowed before any rule
    Given "ops@mailinator.com" is in ADMIN_EMAILS
    When "ops@mailinator.com" signs up
    Then the screening records "allow" decided by "let_in"

  @unit
  Scenario: An invited address that would be refused is marked unsure and under review
    Given "sam@mailinator.com" holds a pending invitation
    When "sam@mailinator.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "hard_rule" with signal "invited"
    And the screening is under review

  @unit
  Scenario: A random-looking address with a numbered suffix scores past the refuse band
    When "xkqzvbt4471@gmail.com" signs up
    Then the screening records "refuse" decided by "score" with signals "random_address" and "numbered_suffix"

  @unit
  Scenario: An ordinary address scores under the allow band
    When "sam.jones@acme.io" signs up
    Then the screening records "allow" decided by "score" with no signals
    And the decision model is not asked

  @unit
  Scenario: A first and last name joined by a separator is not read as one random run
    When "mark.schmidt88@gmail.com" signs up
    Then the screening records "allow" decided by "score" with signal "numbered_suffix"

  @unit
  Scenario: Names with common consonant clusters, and digits between letters, are not read as random
    Then "markschmidt", "kirchschlager", "mattschwartz", "arthur.mkrtchyan" and "bcd123fgh" do not look random
    And "xkqzvbtw" and "xkqzvbt4471" still look random

  @unit
  Scenario: SIGN_UP_SCREENING_MODEL has the screening switch's defaults
    Given SIGN_UP_SCREENING_MODEL is unset
    Then LangWatch Cloud asks the decision model once for a sign-up, in "watch"
    And a self-hosted installation that screens never asks it

  @unit
  Scenario: With the decision model off, an address between the bands is unsure and no model is asked
    Given SIGN_UP_SCREENING_MODEL is "off"
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model is not asked
    And the screening records "unsure" decided by "score" with signal "random_address"
    And the screening is under review

  @unit
  Scenario: In watch, the decision model is asked past the hard rules and the score still decides
    Given SIGN_UP_SCREENING_MODEL is "watch"
    And the decision model answers "allow" with a refuse probability of 0.1
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model is asked once
    And the screening records "unsure" decided by "score" with signal "random_address"
    And the screened fact records the model's answer "allow" and refuse probability 0.1
    And the screening is under review

  @unit
  Scenario: In enforce, the decision model is asked for every sign-up past the hard rules
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.9
    When "sam.jones@acme.io" signs up
    Then the screening records "refuse" decided by "model" with no signals
    And the screened fact records the model's answer "refuse" and refuse probability 0.9

  # The model only makes a verdict stricter than the score: its allow over a score past the
  # refuse band is unsure, so staff decide what the two disagree on.
  @unit
  Scenario: In enforce, the decision model's allow lets an address between the bands in, never one past the refuse band
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "allow" with a refuse probability of 0.2
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "allow" decided by "model" with signal "random_address"
    And the screening is not under review
    But "xkqzvbt4471@gmail.com", past the refuse band, is recorded "unsure" decided by "model" and is under review

  @unit
  Scenario: In enforce, the decision model's refuse is recorded and watch mode still lets the person in
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.8
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "refuse" decided by "model"

  @unit
  Scenario: The decision model reads its probability of refuse through two bands
    Given the decision model allows below 0.40 and refuses at 0.75
    Then a refuse probability of 0.39 answers "allow"
    And refuse probabilities of 0.40 and 0.74 answer "unsure"
    And a refuse probability of 0.75 answers "refuse"
    And a verdict with a label and no probabilities reads as certain

  @unit
  Scenario: In enforce, a probability of refuse between the bands is unsure and held for staff
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers with a refuse probability of 0.6
    When "sam.jones@acme.io" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "model"
    And the screening is under review
    And the screened fact records the model's answer "unsure" and refuse probability 0.6

  @unit
  Scenario: The decision model asks in the words of the tagged versioned prompt
    Given the prompt "screening/account-question" has version 2 tagged "production"
    When the sign-up screening asks the decision model
    Then the classifier is asked the one category question in version 2's instructions and option descriptions
    And the prompt is read by project, handle and tag at most once a minute
    And a newly tagged version is asked in once the minute has passed and its read lands

  @unit
  Scenario: The screened fact records the prompt version the model was asked in
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the prompt "screening/account-question" has version 2 tagged "production"
    When "sam.jones@acme.io" signs up
    Then the screened fact records the prompt handle "screening/account-question" and version 2
    And it holds none of the prompt's words

  @unit
  Scenario: A missing prompt leaves the score's bands to decide
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And no version of the prompt is tagged "production", or the prompt module fails
    When "sam.jones@acme.io" signs up
    Then the classifier is not asked
    And the screening records "allow" decided by "score" with reason "prompt_unavailable"
    And the screening is not under review
    But "xkqzvbtw@gmail.com", whose score is between the bands, is recorded "unsure" and is under review
    And each read's failure is reported once, and a read starts once a minute at most
    But a good copy read earlier is still asked in when a later read fails

  # The prompt read is one in-process lookup, normally tens of milliseconds. A sign-up with no copy
  # waits 300 ms at most for it, which leaves the classifier 1.7 of its 2 seconds.
  @unit
  Scenario: A slow read of the prompt never holds a sign-up that has a good copy
    Given SIGN_UP_SCREENING_MODEL is "watch"
    And the prompt "screening/account-question" version 2 was read more than a minute ago
    And the next read of the prompt is slow
    When "sam.jones@acme.io" signs up
    Then the decision model is asked in version 2 at once, without waiting for the read
    And the sign-ups that ask while it is on its way share that one read
    And once a read lands within 5 seconds, later sign-ups are asked in the version it read
    But a read that fails or takes more than 5 seconds keeps version 2 and is reported
    And a read given up after 5 seconds is discarded, and no other read starts until it settles or 2 minutes pass

  @unit
  Scenario: A read of the prompt that never settles holds off the next read for 2 minutes at most
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And a read of the prompt never settles
    When sign-ups keep arriving
    Then no other read starts for 2 minutes after the stuck one started
    And after that a new read starts, and the stuck one is reported
    And once the new read lands, sign-ups are asked in the version it read, with or without an earlier copy

  @unit
  Scenario: Each api process reads the prompt once as it starts, without waiting on it
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    When an api process starts
    Then the prompt is read once in the background, and the process starts without waiting on it
    And the first sign-up after that read lands is asked in the copy it read
    And a read at start that fails or is slow is reported and holds nothing back
    And a read at start that failed is tried again a minute later, as any failed read is
    And a worker process reads nothing at start

  @unit
  Scenario: A sign-up with no copy of the prompt waits at most 300 milliseconds for it
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And no copy of the prompt has been read yet and its first read is slow
    When "sam.jones@acme.io" signs up
    Then the sign-up waits 300 milliseconds for the read, then the classifier is not asked
    And the screening records the score's verdict, decided by "score", with reason "prompt_unavailable"
    And the wait is reported once for that read, which carries on for the sign-ups after it

  @unit
  Scenario: A prompt that is not the question's shape gives the decision model no answer
    Given the tagged version's text is not JSON holding instructions and exactly the options "allow" and "refuse"
    When the sign-up screening asks the decision model
    Then the classifier is not asked and the model gives no answer, so the score's bands decide
    And the failure names why the prompt was refused without quoting its text

  @unit
  Scenario: SIGN_UP_SCREENING_PROMPT_PROJECT names the project the question is read from
    Given SIGN_UP_SCREENING_PROMPT_PROJECT is unset
    Then LangWatch Cloud reads the question from its own project
    And a self-hosted installation keeps the decision model off even when SIGN_UP_SCREENING_MODEL turns it on
    And a self-hosted installation that names its own project is asked in that project's prompt

  @unit
  Scenario: The hard rules run before the decision model, which never reverses them
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model would answer "allow"
    When "sam@mailinator.com" signs up
    Then the decision model is not asked
    And the screening records "refuse" decided by "hard_rule" with signal "throwaway_domain"

  @unit
  Scenario: An invited address the decision model would refuse is unsure and under review
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And "xkqzvbt4471@gmail.com" holds a pending invitation
    And the decision model answers "refuse" with a refuse probability of 0.9
    When "xkqzvbt4471@gmail.com" signs up
    Then the screening records "unsure" decided by "model" with signals "random_address", "numbered_suffix" and "invited"
    And the screening is under review

  @unit
  Scenario: A decision model that does not answer within 2 seconds leaves the score's bands to decide
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model never answers
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model's answer is given up after 2 seconds and the classifier is told to stop
    And the sign-up is allowed
    And the screening records "unsure" decided by "score" with reason "model_timed_out"
    But "sam.jones@acme.io", whose score allows it, is recorded "allow" and is not under review

  @unit
  Scenario: A decision model that fails leaves the score's bands to decide and is reported
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model fails, as on a 500 from the classifier
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "score" with reason "model_failed"
    And "xkqzvbt4471@gmail.com", past the score's refuse band, is recorded "refuse" decided by "score"
    And the failure is reported without the address or the name

  @unit
  Scenario: A rate-limited classifier leaves the score's bands to decide
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the classifier skips the sign-up as rate limited
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "unsure" decided by "score" with reason "model_capped"

  @unit
  Scenario: A decision model that is not configured is unavailable
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And instant-eval-judge skips the sign-up as not configured
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "unsure" decided by "score" with reason "model_unavailable"

  # A model that could not answer (ADR-223 v26): no answer is not a pass. A key or a switch that
  # turns the model off on purpose is not a missing answer. The "existing" and "company" doors never
  # start this hold, so an account made before it is not held by it. A hold a sign-up did start
  # stays with the account at both doors until staff accept it (v27).
  @unit
  Scenario: On LangWatch Cloud in enforce, a new account the score allows is held when the decision model could not answer
    Given SIGN_UP_SCREENING and SIGN_UP_SCREENING_MODEL are "enforce" on LangWatch Cloud
    And the decision model fails, times out, is rate limited or has no prompt to ask in
    When "sam.jones@acme.io" signs up
    Then the sign-up is allowed, so the person gets in
    And the screening records "unsure" decided by "score" with the missing answer's reason and is under review
    And the doors that spend or reach the workflow runner refuse the account until staff accept it
    And creating a company afterwards does not end the hold

  @unit
  Scenario: Good signs keep a new account out of the hold when the decision model could not answer
    Given SIGN_UP_SCREENING and SIGN_UP_SCREENING_MODEL are "enforce" on LangWatch Cloud
    And the decision model fails
    When an address on the let-in list, an invited address, an address with an established GitHub account or one on the Google profile's own hosted domain signs up
    Then the screening records "allow" and the account is not under review
    But an address on a Google hosted domain that is not its own is held

  @unit
  Scenario: The hold for a missing answer stays off outside LangWatch Cloud, in watch and without a model
    Given the decision model gives no answer
    When "sam.jones@acme.io" signs up on a self-hosted installation, or with either switch on "watch", or with the model off or its key missing
    Then the screening records "allow" decided by "score" and the account is not under review

  @unit
  Scenario: The hold for a missing answer never reaches an account made before it
    Given SIGN_UP_SCREENING and SIGN_UP_SCREENING_MODEL are "enforce" on LangWatch Cloud
    And the decision model fails
    When an account made before screening existed asks a door that reaches the workflow runner, or an allowed founder renames their company
    Then the screening records "allow" decided by "score" and the account is not under review

  @unit
  Scenario: A hold for a missing answer outlives a link to the account that was never written
    Given "sam.jones@acme.io" signed up and was held because the decision model could not answer
    And recording which account the sign-up made failed
    When the account reaches a gated door, or its founder creates a company, a day later and the decision model now answers "allow"
    Then the account is still held, on its sign-up's own screening, and no second screening of it is recorded
    And it stays held after its sign-up's attempt is swept
    And once staff accept it, or once it holds a paid seat, it is not held

  @unit
  Scenario: An invitation sent after a missing answer lets the same sign-up through
    Given "sam.jones@acme.io" was held because the decision model could not answer
    When the address is invited and signs up again within the reuse window
    Then the sign-up is screened again with the signal "invited" and recorded "allow"
    But with no invitation the same screening answers again and the decision model is not asked a second time

  @unit
  Scenario: The decision model is shown the door, the address, the name and the company name, each capped at 200 characters
    Given SIGN_UP_SCREENING_MODEL is "watch"
    When "xkqzvbtw@gmail.com" signs up through the email door with a 300-character name
    Then the classifier is asked the one sign-up question about a text holding the door, the address and the first 200 characters of the name, one field per line
    And a line break typed into the name cannot start a field of its own

  @unit
  Scenario: The decision model's call is traced with ids and enums only
    When the decision model answers "refuse" with a refuse probability of 0.9
    Then a span records the door, the outcome, the answer and the refuse probability
    And the span holds neither the address nor the name

  # The decision model goes through our own AI gateway (ADR-223, the gateway revision). The Jev
  # provider key lives once, as a model provider in the screening prompt's project; organization
  # holds two virtual keys minted there by an operator: SIGN_UP_SCREENING_GATEWAY_KEY for
  # sign-ups and SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY for companies, each with its own rate
  # limit, budget and pinned Jev version behind the alias "sign-up-screening". There is no
  # fallback to JEV_API_KEY. A call the gateway refuses or cannot answer is no answer, and the
  # score's bands decide, as on every no-answer (ADR-223 v18).

  @unit
  Scenario: The decision model asks Jev through the AI gateway on the sign-up screening key
    Given SIGN_UP_SCREENING_GATEWAY_KEY and SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY are set
    When the sign-up screening asks the decision model
    Then instant-eval-judge's classify is called with the one category question, in the prompt's words, with options "allow" and "refuse", and a 2-second stop signal
    And with a decision model on the gateway's "/v1/systemone", on the System One wire, naming the model "sign-up-screening" and carrying the sign-up screening key
    And marked as metered by the gateway, so the judge writes no spend row of its own
    And a company created or renamed is asked on the company screening key, so renames cannot spend the sign-ups' rate limit or budget

  @unit
  Scenario: The gateway is reached at the control plane's own address for it
    Given LW_GATEWAY_INTERNAL_URL, LW_GATEWAY_PUBLIC_URL and LW_GATEWAY_BASE_URL are set
    When the sign-up screening asks the decision model
    Then it calls the gateway at LW_GATEWAY_INTERNAL_URL, else LW_GATEWAY_PUBLIC_URL, else LW_GATEWAY_BASE_URL

  @unit
  Scenario: Without the sign-up screening gateway key the decision model is off
    Given SIGN_UP_SCREENING_MODEL is "enforce" on LangWatch Cloud
    And SIGN_UP_SCREENING_GATEWAY_KEY is not set
    When the process boots
    Then the decision model is off and is never asked, so the score's bands decide

  @unit
  Scenario: A company with no company screening gateway key gets no model answer
    Given SIGN_UP_SCREENING_GATEWAY_KEY is set and SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY is not
    When a company is screened
    Then instant-eval-judge is not called
    And the decision model gives no answer with reason "model_unavailable", so the score's bands decide

  @unit
  Scenario: The decision model never falls back to the direct classifier key
    Given the gateway gives no answer for a sign-up
    When the sign-up screening asks the decision model
    Then instant-eval-judge is asked once, through the gateway, and never on LangWatch's own classifier key

  @unit
  Scenario Outline: A gateway that refuses or cannot answer gives no model answer
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the gateway <fails>, which the judge reports as "<skip>"
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model gives no answer with reason "<reason>"
    And the score's bands decide, as on every no-answer
    And the failure is <reported>, and the address and the name are in no report of it

    Examples:
      | fails                                                  | skip                            | reason        | reported     |
      | is down or unreachable                                 | classifier_provider_unavailable | model_failed  | reported     |
      | answers 429, the key past its rate limit               | classifier_rate_limited         | model_capped  | not reported |
      | answers 402 "budget_exceeded", the key over its budget | classifier_rate_limited         | model_capped  | not reported |
      | relays a 402 from TypeSafe, our account out of credit  | classifier_key_invalid          | model_failed  | reported     |
      | answers 401, the key unknown or revoked                | classifier_key_invalid          | model_failed  | reported     |
      | answers 404, a route or alias it does not serve        | classifier_failed               | model_failed  | reported     |

  @unit
  Scenario: A gateway slower than the 2-second limit gives no model answer
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the gateway does not answer within 2 seconds
    When "xkqzvbtw@gmail.com" signs up
    Then the call is stopped and the decision model gives no answer with reason "model_timed_out"
    And the score's bands decide, as on every no-answer

  # Each check through the gateway is a trace in the screening prompt project, the project both
  # keys live in, with structural content. The check's outcome joins that trace as its parent
  # span. Neither the call nor the outcome carries personal data (ADR-223, the gateway revision).

  @unit
  Scenario: The gateway call joins the screening's own trace and names only the door and the prompt version
    Given SIGN_UP_SCREENING_GATEWAY_KEY is set
    When "Sam Jones" signs up as "sam.jones@acme.io" and the decision model is asked
    Then the gateway call carries a traceparent whose trace and parent span are derived from the screening id
    And it is the screening id of the screened fact that screening sends, so the gateway span and the outcome span share one trace
    And its X-LangWatch-Metadata names only the door and the prompt's handle and version
    But neither header holds the address, the name, the domain or the text shown to the model

  @unit
  Scenario: The screening's outcome is recorded on its gateway trace in the screening prompt project
    Given the screening prompt project is set
    And a sign-up was screened through the gateway and the model answered "unsure" with a refuse probability of 0.55
    When its screened fact is recorded
    Then one span is recorded in the screening prompt project, on the trace the gateway call joined, as the gateway span's parent
    And its metadata holds the verdict, the layer that decided, the model's answer and refuse probability, and the prompt's handle and version
    And a screening the model gave no answer holds the no-answer reason in place of the answer and probability
    And the same fact recorded twice records the same span

  @unit
  Scenario: The outcome on the gateway trace holds no personal data
    Given "Sam Jones" signs up through Google as "sam.jones@acme.io", hosted domain "acme.io", and creates the company "Acme Robotics"
    When each screening's outcome is recorded on its gateway trace
    Then neither the outcome spans nor the gateway calls' headers hold the address, the name, the domain, the company name or the text shown to the model
    And they hold no IP, as the screening is never given one

  @unit
  Scenario: A screening that never asked the decision model records no outcome span
    Given the screening prompt project is set
    When a screening is decided by a hard rule, gives no answer as "model_unavailable" or "prompt_unavailable", or the model is off
    Then no span is recorded
    And a deployment with no screening prompt project records none either
    But a model asked with a key and a prompt that fails before its call leaves the gateway, as on an over-long prompt, still records its outcome as an error span, alone on its trace

  @unit
  Scenario: The sign-up screening reports whether both gateway keys are set and valid
    Given SIGN_UP_SCREENING_GATEWAY_KEY is set and the gateway accepts it and lists the model "sign-up-screening" for it
    And SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY is set and the gateway refuses it
    When the screening gateway keys are checked
    Then the sign-up key reads "valid" and the company key reads "invalid"
    And a key that is not set reads "not_set", one whose key list lacks "sign-up-screening" reads "no_model", and one the gateway did not answer for reads "unreachable"
    And neither key's value appears in the answer

  @unit
  Scenario: The sign-up question goes to the hosted classifier in its own wire shape and its answer is read back
    When the sign-up question is put on the hosted classifier's wire
    Then it is one "choice" question whose criteria are "allow" and "refuse"
    And the classifier's probabilities for "allow" and "refuse" read back as the refuse probability

  @unit
  Scenario: An established GitHub account weighs against a random-looking address
    Given the GitHub account behind the sign-up is three years old with ten public repositories
    When "xkqzvbtw@gmail.com" signs up through GitHub
    Then the screening records "allow" decided by "score" with signals "random_address" and "established_github"

  @unit
  Scenario: A company Google Workspace domain weighs against a random-looking address
    Given the Google profile behind the sign-up names the hosted domain "acme.io"
    When "xkqzvbtw@acme.io" signs up through Google
    Then the screening records "allow" decided by "score" with signals "random_address" and "company_google_domain"

  @unit
  Scenario: A repeat screening within 30 minutes reuses the verdict and records nothing new
    Given "xkqzvbt4471@gmail.com" was screened 10 minutes ago
    When "XKQZVBT4471@gmail.com" signs up again
    Then the same screening id and verdict come back
    And one screened fact and one attempt are recorded in all

  @unit
  Scenario: A screening older than 30 minutes is not reused
    Given "sam.jones@acme.io" was screened 31 minutes ago
    When "sam.jones@acme.io" signs up again
    Then a new screening id comes back
    And two screened facts are recorded in all

  @unit
  Scenario: The attempt store keeps the address and name under the screening id
    When "Sam Jones" signs up as "sam.jones@acme.io" through the email door
    Then the attempt store holds "sam.jones@acme.io" and "Sam Jones" under the screening id

  @unit
  Scenario: The daily sweep deletes attempts older than 90 days
    Given an attempt for "old@acme.io" stored 91 days ago
    And an attempt for "new@acme.io" stored 89 days ago
    When the daily sweep runs
    Then only the attempt for "new@acme.io" remains

  # Erasure finds the account's addresses through the attempts linked to it. A link that failed
  # (reported, never thrown) leaves no row naming the account, so that address's attempts last
  # until the 90-day sweep. Likewise, when a fact cannot be sent and the drop of its attempt also
  # fails, that attempt can be reused for up to 30 minutes with no fact behind it; both failures
  # are reported.
  @unit
  Scenario: Erasing an account deletes its attempts and every attempt for its address
    Given "sam.jones@acme.io" signed up and the account was linked to its screening
    And an earlier attempt for "sam.jones@acme.io" was never linked
    And "other@acme.io" has an attempt of its own
    When the account is erased
    Then no attempt for "sam.jones@acme.io" remains
    And the attempt for "other@acme.io" remains

  @unit
  Scenario: The sweep wakes daily and an erased account reaches the attempt store
    Then the signup_screening pipeline wakes its sweep once a day
    And a user erased fact deletes that account's attempts

  @unit
  Scenario: The screened fact carries ids and enums only
    Then a SignUpScreened fact holds screeningId, door, decision, decidedBy, signalIds, underReview and occurredAt and nothing else
    And when the decision model was asked, it also holds the model's answer and refuse probability, or why it gave none
    And the prompt's handle and version when one was read
    And it never holds an address, a name or a company name

  @unit
  Scenario: A screening that cannot be stored lets the person in
    Given the attempt store is unreachable
    When "sam.jones@acme.io" signs up
    Then the sign-up is allowed
    And the failure is reported
    And when the screened fact cannot be sent, the stored attempt is dropped so the next sign-up screens anew

  @unit
  Scenario: The social and SSO doors screen in the user-create hook with the name and provider facts
    Given the GitHub account behind the sign-up is three years old with ten public repositories
    When "Sam Jones" signs up through GitHub as "sam@acme.io"
    Then the user-create hook screens "sam@acme.io" once on the "social" door with the name and the GitHub facts

  @unit
  Scenario: A sign-up refused for a taken inbox is never screened
    Given an account already holds the inbox "dev@acme.example"
    When "dev+ops@acme.example" signs up through any door
    Then checkSignUp refuses it with code "auth_sign_up_inbox_taken"
    And the screening is not asked, so the decision model never sees it

  @unit
  Scenario: The social and SSO doors do not screen an address the sign-up policy refused
    Given the sign-up policy refuses "stranger@example.com"
    When "stranger@example.com" signs up through Google
    Then no screening is asked

  @unit
  Scenario: The passkey door screens once, after the ceremony is verified
    When "sam@acme.io" finishes a passkey sign-up
    Then the passkey door screens "sam@acme.io" once on the "passkey" door, before the account is written

  @unit
  Scenario: The email door screens once, at credential registration
    When "Sam Jones" registers a password as "sam@acme.io"
    Then credential registration screens "sam@acme.io" once on the "email" door with the name, after the address proof is claimed
    And a refused address proof screens nothing

  @unit
  Scenario: A provider's profile facts reach the screening
    When GitHub's profile for the sign-up says the account was created three years ago, with ten public repositories and four followers
    And Google's profile for another sign-up names the hosted domain "acme.io"
    Then the request keeps those facts for the screening

  # Slice 2: staff review. Each screening is a line on the person's one card in #new-signups
  # (ADR-228, specs/internal-notices/sign-up-cards.feature). The repo has no Slack interaction
  # endpoint, so Accept and Switch off are links to the Ops pages where staff act: Accept on the
  # users page, Switch off on ADR-209's suspension page with its passkey.

  @unit @integration
  Scenario: Accept clears the review and records an accepted fact with ids only
    Given "user_sam" signed up and was screened "unsure"
    When an operator accepts the sign-up in Ops
    Then an accepted fact holding the screening id, "user_sam", the operator's id and when is recorded
    And the account is no longer under review
    And accepting it again records nothing

  @unit
  Scenario: Switching an account off while under review is recorded with ids only
    Given "user_sam" signed up and was screened "unsure"
    When an operator suspends "user_sam" on the suspensions page
    Then a switched-off fact holding the screening id, "user_sam" and when is recorded
    And the account's review stays open: switching off is not accepting

  @integration
  Scenario: The Ops users list tints each account by its verdict and tags the ones under review
    Given "user_sam" was screened "unsure" and "user_kim" was screened "allow"
    When an operator opens the Ops users list
    Then "user_sam" shows an amber "Unsure" tag and an "Under review" tag
    And "user_kim" shows a green "Allowed" tag

  @integration
  Scenario: The Ops users list accepts a sign-up from its row or from the Slack link
    Given "user_sam" was screened "unsure"
    When an operator opens "/ops/users?q=user_sam&review=accept" and confirms
    Then the sign-up is accepted and the "Under review" tag goes

  @integration
  Scenario: The suspensions page opens the suspend dialog for the account a Switch off link names
    When an operator opens "/ops/suspensions?suspend=user_sam"
    Then the suspend dialog opens with "user_sam" filled in, still signed with the operator's passkey

  # The review hold (ADR-223 decision 3). An account under review is held from every door marked
  # spends, mintsCredential or sendsToUrl until it is accepted: model calls, API keys, virtual
  # keys, saved provider credentials, webhooks and other URLs the server calls. organization
  # answers isUnderReview by user id from its SignUpReview row (ids only, kept past the attempt
  # sweep); auth's door asks it once per request. The hold applies only with
  # SIGN_UP_SCREENING=enforce: watch refuses nobody, and off screens nothing.

  @unit
  Scenario: In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When the account asks a door that spends, mints a credential or sends to a URL
    Then the door refuses it with code "account_under_review" and the words "We're checking your account. This can take up to a day. You can look around and set things up in the meantime. Questions? Email support@langwatch.ai."
    And a self-hosted install, which reviews its own accounts, says "Questions? Ask your administrator." instead
    And neither says why the account is held

  @integration
  Scenario: A held person can email support from the message
    When the app shows a held person that their account is being reviewed
    Then "support@langwatch.ai" in the message is a link that opens an email to it

  @unit
  Scenario: Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account
    Given a REST route and a tRPC procedure marked spends, mintsCredential or sendsToUrl
    When a person whose account waits on review calls one
    Then the door asks about that person once per request and refuses the call
    And a person's own key is held as that person
    And an unmarked route, a sendsToUrl mark whose condition does not hold, and a system caller ask nothing

  # The hold follows the person, not the team (ADR-223 v27). A key with no person behind it answers
  # for the organization's founder, kept on the organization when it is created, and for the people
  # behind the key: whoever made it, and whoever it descends from. A person's own keys and every key
  # they would make are held as that person.

  @unit
  Scenario: A key with no person behind it is held while the organization's founder waits on review
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization whose founder waits on review
    When its project's own key, or another key no person owns, calls a route that spends, mints a credential or sends to a URL
    Then the door refuses it with code "account_under_review"
    And the same key still sends traces, as ingestion is never held
    And once staff accept the founder, or in a paying organization, or outside enforce, the key is not held
    And tRPC answers no key at all: a call with no session is refused as unauthenticated

  @unit
  Scenario: A held person who joins a team does not hold the team's keys
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization whose founder was accepted
    When a person who waits on review joins it without an invitation
    Then its project's own key and the keys its other members made are not held
    But the person who joined is still refused every door that spends, mints a credential or sends to a URL

  @unit
  Scenario: A key made by a person who is held later is held with them
    Given SIGN_UP_SCREENING is "enforce"
    And a member made a key no person owns in a free organization whose founder was accepted
    When that member's account waits on review
    Then that key is held, and the organization's other keys are not
    And a key made through another person's key is held with either of them
    And a key whose maker was never recorded answers for the founder alone

  @unit @integration
  Scenario: A virtual key or a LangWatch API key is held at the LangWatch models with the people behind it
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization whose founder was accepted
    When the person who made a virtual key, or whom it acts for or descends from, waits on review
    Then a LangWatch models call with that key is refused with code "account_under_review" and no model runs
    And a call with a LangWatch API key is refused the same way while the person behind that key waits
    And calls with the organization's other keys are answered

  @unit
  Scenario: The people behind a key are read only where one of them could be held
    Given a key with no person behind it
    When it calls a gated door in a paying organization, or outside enforce
    Then the key is not held and nothing is read about who is behind it

  @unit @integration
  Scenario: The organization's keys stay held when its held founder leaves
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization whose founder waits on review, with a second member who was accepted
    When the founder leaves, is removed or is disabled
    Then its project's own key stays held until staff accept the founder

  @unit @integration
  Scenario: An organization with no founder recorded keeps its earliest member as its founder
    Given an organization created before founders were recorded
    When the background step records founders, or a key with no person behind it is asked about first
    Then the member who joined first is recorded as the founder, disabled or not
    And a founder already recorded is never replaced
    And the step resumes after the last page it saved, and a dry run records nothing
    And the earliest member is recorded before they are removed, and an organization without members counts for nothing

  @unit
  Scenario: A key with no person behind it waits until the founder and the maker are screened
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization whose founder "xkqzvbtw@gmail.com" was made before screening and has no review
    When its project's own key calls a route that spends, mints a credential or sends to a URL
    Then the founder is screened once on the "existing" door, shared with the founder's own gated requests
    And the key is held while the founder waits on review, and let through when the founder is allowed
    And neither the other members nor anyone in a paying organization is screened for its keys

  @unit
  Scenario: A key's maker who cannot be read refuses a mint and lets spending through
    Given SIGN_UP_SCREENING is "enforce"
    And who made a key with no person behind it cannot be read
    When the key mints a credential
    Then the call fails and nothing is minted
    But a route that spends or sends to a URL answers for the founder alone

  @unit @integration
  Scenario: Every screen a held person can be refused on shows the held message
    Given a person whose account waits on review
    When they generate a scenario, allow an MCP connection, test an HTTP agent in a workflow, or try an evaluation on samples
    Then the screen says "We're checking your account" with what to do next, never "account_under_review"

  @unit
  Scenario: The CLI login mints no key for an account under review
    Given SIGN_UP_SCREENING is "enforce"
    And a person whose account waits on review approved a CLI login
    When the CLI exchanges the device code
    Then the exchange is refused with code "account_under_review" and no key is minted
    And the device code stays redeemable, so a poll after the review is accepted signs in
    And a login that reaches every organization grows no key for one joined while the account waits

  # The runner gate (ADR-223). With SIGN_UP_RUNNER_GATE on, the default, a free account whose
  # screening verdict is refuse or unsure is refused at every door that reaches the per-project
  # workflow runner, in watch as in enforce. The hold's exemptions apply, and where the decision
  # model gave no answer the recorded verdict stands: the score's (v18), or "unsure" for a new
  # account on LangWatch Cloud in enforce (ADR-223 v26).
  # Other doors stay as SIGN_UP_SCREENING says.
  @unit
  Scenario: In watch, an account the screening would refuse is refused at the doors that reach the workflow runner
    Given SIGN_UP_SCREENING is "watch"
    And "xkqzvbt4471@gmail.com" signed up and the screening recorded "refuse", or a company of theirs was flagged
    When the account, or a key no person owns in its free organization, asks a door that reaches the workflow runner
    Then the door refuses it with code "account_under_review"
    But a door that spends without reaching the runner lets it through, as watch holds nobody
    And with SIGN_UP_RUNNER_GATE "false" the runner doors let it through

  @unit
  Scenario: In watch, an account the screening allowed reaches the workflow runner
    Given SIGN_UP_SCREENING is "watch"
    And "sam.jones@acme.io" signed up and the screening allowed it
    When the account asks a door that reaches the workflow runner
    Then the door lets it through

  @unit
  Scenario: A paying organization's member, or an account staff accepted, reaches the workflow runner whatever its verdict
    Given SIGN_UP_SCREENING is "watch"
    And "xkqzvbtw@gmail.com" signed up and was screened "unsure"
    When the account holds a seat in an organization on a paid plan, or an operator accepted it
    Then the doors that reach the workflow runner let it through

  @unit
  Scenario: An account with no screening is screened at a runner door before it is decided
    Given SIGN_UP_SCREENING is "watch"
    And an account "xkqzvbtw@gmail.com" made before screening existed
    When the account asks a door that reaches the workflow runner
    Then the screening runs once on the "existing" door before the door answers
    And the door refuses the account it recorded "unsure"

  @unit
  Scenario: An account the runner gate refuses can always be accepted, even once its attempt is gone
    Given SIGN_UP_SCREENING is "watch" and "xkqzvbtw@gmail.com" signed up and was screened "unsure"
    And its attempt was swept after 90 days, or the account was switched off
    Then the Ops users list still tags it under review
    And Accept records an accepted fact and the doors that reach the workflow runner let it through

  @unit
  Scenario: Where the decision model gave no answer, the other layers decide at the runner doors
    Given SIGN_UP_SCREENING_MODEL is "enforce" and the decision model gives no answer
    When "sam.jones@acme.io" signs up and is recorded "allow" decided by "score"
    Then the doors that reach the workflow runner let it through, as the score allowed it
    But "xkqzvbtw@gmail.com", whose score is unsure, is refused there
    And an account recorded "unsure" for a missing answer before this rule is still read by its score there

  @unit
  Scenario: Every door that reaches the workflow runner carries the runsCode mark
    Then scenario runs and agent tests, the HTTP agent test, workflow runs, studio events and optimization, suite and run-plan runs, prompt execution, experiment runs, evaluations and guardrails, and creating, changing, switching or copying a monitor, an experiment saved as one included, are marked runsCode
    And running an online evaluation over past traces is marked runsCode
    And warming the evaluator runner, creating, changing, restoring or copying an evaluator, and saving a workflow as an evaluator are marked runsCode
    And a route or procedure marked runsCode asks the door about its caller's account for the runner

  @integration
  Scenario: The experiments page keeps working when warming the runner is refused
    Given the account is refused at the doors that reach the workflow runner
    When the experiments page warms the runner
    Then no error is shown and the page stops warming until it is opened again

  @unit
  Scenario: Creating keys, saving a provider credential, webhooks and model calls carry their marks
    Then creating an API key, a virtual key, an ingestion key or an MCP token is marked mintsCredential
    And saving a model provider, a webhook endpoint or a webhook automation is marked sendsToUrl
    And model calls on the platform's keys, voice sessions and AI trace search included, are marked spends

  @unit
  Scenario: Creating an organization or a project spends nothing, so an account under review may do both
    Given SIGN_UP_SCREENING is "enforce" and an account waits on review
    When it creates an organization or a project, through onboarding or on its own
    Then neither the organization create nor the project create carries a spends, mintsCredential or sendsToUrl mark
    And what spends inside them stays held on its own door: model calls, keys, provider credentials and webhooks

  @unit
  Scenario: An account the screening allowed is never held
    Given SIGN_UP_SCREENING is "enforce"
    And "sam.jones@acme.io" signed up and the screening allowed it
    Then the account is not under review

  @unit
  Scenario: A sign-up the screening would refuse that still got in waits on review
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbt4471@gmail.com" was refused, but got in as an organization's own connection lets it
    Then the account is under review

  @unit
  Scenario: Watch mode holds nobody but still screens an account at its first gated door
    Given SIGN_UP_SCREENING is "watch"
    And an account "xkqzvbtw@gmail.com" made before screening existed
    When the account asks a gated door
    Then the account is not held, and the request does not wait for the screening or the decision model
    And the screening records "unsure" on the "existing" door, linked to the account
    And requests arriving while it runs start no second screening

  # The attempt, the screened fact and the card record what the screening decided, so watch
  # still says "would be held". The account's review row holds only when it is written in
  # enforce, and nothing re-screens an account, so a watch-era verdict never holds later.
  @unit
  Scenario: A verdict recorded in watch does not hold the account once enforce is turned on
    Given SIGN_UP_SCREENING was "watch" when "xkqzvbtw@gmail.com" signed up, or created a company the screening flagged
    When SIGN_UP_SCREENING is turned to "enforce"
    Then the account is not under review
    And the attempt and the screened fact still record that the screening would hold it

  @unit
  Scenario: With screening off nobody is held and nothing is screened
    Given SIGN_UP_SCREENING is "off"
    And an account "xkqzvbtw@gmail.com" made before screening existed
    When the account asks a gated door
    Then the account is not held
    And no screening is recorded

  @unit
  Scenario: An account made before screening is screened at its first gated door
    Given SIGN_UP_SCREENING is "enforce"
    And an account "xkqzvbtw@gmail.com" made before screening existed
    When the account asks a gated door
    Then the screening runs once on the "existing" door with the account's address and name
    And the account is under review
    And a second gated door asks no new screening

  @unit
  Scenario: An existing account the rules would refuse is held, not refused
    Given SIGN_UP_SCREENING is "enforce"
    And an account "sam@mailinator.com" made before screening existed
    When the account asks a gated door
    Then the account is under review

  @unit
  Scenario: An existing account the screening holds shows as held on its card
    Given SIGN_UP_SCREENING is "enforce"
    And accounts made before screening reach their first gated door
    Then the person's card in #new-signups says "Held" at the "Old account" door, with Accept and Switch off, for each one held
    And an existing account the screening allowed opens no card

  @unit
  Scenario: An existing account in a paying organization is screened for the record but never held
    Given SIGN_UP_SCREENING is "enforce"
    And an account "xkqzvbtw@gmail.com" made before screening existed, a member of an organization on a paid plan
    When the account asks a gated door
    Then the screening records "unsure" decided by "score" on the "existing" door
    And the decision model is not asked, so no customer's details reach it
    And the account is not under review

  @unit
  Scenario: A member who joins a paying organization after sign-up is not held
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When the account takes a seat in an organization on a paid plan, through SSO or an invitation
    Then the account is not under review, and the seat's release is accepted, so it stays free once the seat goes
    And no key of a free organization it also belongs to is held for it
    And a paid seat that cannot be read keeps the hold, and the failure is reported

  @unit
  Scenario: An account switched off and back on still waits on review until staff accept it
    Given SIGN_UP_SCREENING is "enforce"
    And "user_sam" signed up and the screening put the account under review
    When an operator switches "user_sam" off and later back on
    Then the account is still under review and Accept is still on offer
    And a paid seat taken while the account is off does not release it, at a gated door or in the read of the waiting accounts
    And without a paid seat, only an operator's Accept records the accepted fact and frees the account
    And once switched back on, a paid seat frees it like any other and records the accepted fact once

  @unit
  Scenario: An account accepted before its review is written stays accepted
    Given "user_sam" signed up and was screened "unsure"
    And an operator accepts the sign-up before the door has written the account's review
    When the door writes the account's review, or a company check puts it under review just after
    Then the account is not under review

  @unit
  Scenario: Accept lifts the review hold, even when the attempt was already swept
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When an operator accepts the sign-up in Ops
    Then the account is not under review and its gated doors work again
    And an account whose attempt the daily sweep removed still gets its accepted fact and is freed

  @unit
  Scenario: An Accept whose settlement failed is pressed again and published again
    Given SIGN_UP_SCREENING is "enforce"
    And an operator accepted a held sign-up, and its accepted fact went out but the hold was not settled
    When the operator accepts it again in Ops
    Then the account is still offered for Accept, its accepted fact is recorded again and the hold is settled

  @unit
  Scenario: The hold outlives the 90-day attempt sweep
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up, was put under review and was accepted 91 days ago
    When the daily sweep runs
    Then the account is still not under review and is not screened again

  @unit
  Scenario: A review read that fails holds a credential mint and lets spending and sending through
    Given SIGN_UP_SCREENING is "enforce"
    And the review store is unreachable
    When an account, or a key with no person behind it, asks a door that mints a credential
    Then the door refuses it with code "account_under_review"
    But a door that spends or sends to a URL lets it through
    And each failure is reported
    And every route and procedure that mints a credential asks the door to hold the caller should the review not be read
    And outside enforce nothing is held

  @unit
  Scenario: Erasing an account deletes its review
    Given "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When the account is erased
    Then no review remains for the account

  @integration
  Scenario: The review and attempt stores keep the hold's promises on Postgres
    Given the account review store and the sign-up attempt store on Postgres
    Then an account's first stored review wins and a later one changes nothing
    And settling accepts a review that waits or never waited, keeps its first time and says whether it changed
    And erasing an account deletes its review and no other
    And an attempt is found by its screening id
    And a review that never waited can be put under review, while an accepted one cannot
    And look-alike company names are read back by their series key inside the window only, newest first
    And the same contract holds on the memory store the unit tests use

  @unit @regression
  Scenario: A hold placed after an account was let through is seen at its next gated call
    Given SIGN_UP_SCREENING is "enforce"
    And an account the screening allowed has passed a gated door on this process
    When a later screening of the same account puts it under review
    Then its next gated call is refused, on this process and on any other
    And only an account staff accepted is remembered as never held again

  # The company-name check (ADR-223 decision 8). Every company a person creates (onboarding's
  # first company and every other way to create an organization) or renames is screened on the
  # door "company", after the let-in list and the hard rules on the founder's address. The name
  # is folded (case, full-width and look-alike letters), stripped of separators, and each run of
  # digits is read as one number. It needs a number and at least two letters. A name that differs
  # only by its number from enough company names other founders had screened inside the window
  # is part of a series: "unsure", decided by "series". The window and the count are config. With
  # no series, the decision model is asked with the company name. The company name is kept in
  # the attempt store, swept with it, and never in the fact.

  @unit
  Scenario: Company names are folded and stripped before they are compared
    Then "ACME-1001", "acme 1002", "ａｃｍｅ１００３" and "Acme_1006" all read as "acme" and a number
    And "Northwind 7 Systems" keeps the word after its number, so "Acme_1004 Systems" is another name
    And "Studio Labs" has no number, "X1" has one letter only, and a Cyrillic look-alike letter reads as its Latin twin

  @unit
  Scenario: A company name that differs from recent company names only by its number is a series
    Given SIGN_UP_COMPANY_SERIES_MIN_MATCHES is 2 and SIGN_UP_COMPANY_SERIES_WINDOW_HOURS is 48
    And other founders' companies "acme1001" and "Acme-1002" were screened in the last 48 hours
    When a person creates the company "ACME 1003"
    Then the screening records "unsure" decided by "series" with signal "company_name_series" on the "company" door
    And the decision model is not asked
    And "Northwind 12 Systems" after "Northwind 7 Systems" and "northwind-9-systems" is a series too

  @unit
  Scenario: Company names that differ by more than their number are not a series
    Given other founders' companies "B2B Leads" and "B2B Growth" were screened in the last 48 hours
    When a person creates the company "B2C Shop"
    Then the screening is not decided by "series"
    And "Web3 Studio" after "Web3 Labs" and "Web3 Capital" is not a series either

  @unit
  Scenario: A founder's own earlier company names are not a series
    Given the founder created "Studio 54" and renamed it "Studio 55" in the last 48 hours
    When the founder renames it "Studio 56"
    Then the screening is not decided by "series"

  @unit @integration
  Scenario: The same company name from other founders is not a series
    Given other founders' companies "Northwind 7 Systems" and "northwind-7-systems" were screened in the last 48 hours
    When a person creates the company "NORTHWIND 7 SYSTEMS"
    Then the screening is not decided by "series"
    And copies of the new name never hide the look-alikes that differ by their number

  @unit
  Scenario: A two-letter tag with a number is still read as a series
    Given other founders' companies "ab1001" and "ab-1002" were screened in the last 48 hours
    When a person creates the company "AB 1003"
    Then the screening records "unsure" decided by "series"

  @unit @integration
  Scenario: The series check reads only look-alikes, so a crowded window hides no series
    Given other founders' companies "acme1001" and "Acme-1002" were screened in the last 48 hours
    And a thousand unrelated companies were screened after them
    When a person creates the company "acme1003"
    Then the screening records "unsure" decided by "series"

  @unit
  Scenario: One look-alike, or look-alikes outside the window, are not a series
    Given SIGN_UP_COMPANY_SERIES_MIN_MATCHES is 2 and SIGN_UP_COMPANY_SERIES_WINDOW_HOURS is 48
    And the company "acme1001" was screened in the last 48 hours and "acme1000" three days ago
    When a person creates the company "acme1002"
    Then the screening is not decided by "series"

  @unit
  Scenario: A placeholder company name with a number is not a series
    Given other founders' companies "Test 1" and "test-2" were screened in the last 48 hours
    When a person creates the company "TEST 3", or "Demo 4", "Team 5", "Project 6" or "Org 7"
    Then the screening is not decided by "series"

  @unit
  Scenario: A short numbered company name with no series behind it is not flagged
    When a person creates the company "AI21 Labs"
    Then the screening is not decided by "series"

  @unit
  Scenario: A company name with no series is put to the decision model with the company name
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.9
    When a person creates the company "Northwind Traders"
    Then the classifier's text holds the company name
    And the screening records "refuse" decided by "model" on the "company" door

  @unit
  Scenario: With no answer from the decision model, a company name is decided by the score's bands
    Given SIGN_UP_SCREENING is "enforce" and SIGN_UP_SCREENING_MODEL is "enforce"
    And "sam.jones@acme.io" signed up and the screening allowed it
    And the decision model gives no answer
    When the founder creates the company "Northwind Traders"
    Then the screening records "allow" decided by "score" on the "company" door with the missing answer's reason
    And the account is not under review
    And so renames that spend the company rate key let a later doubtful name pass on the founder's score

  @unit
  Scenario: In enforce, a flagged company holds its founder's account and its card says held
    Given SIGN_UP_SCREENING is "enforce"
    And "sam.jones@acme.io" signed up and the screening allowed it
    When the founder creates a company the screening flags
    Then the account is under review
    And the founder's card says "Held" with the company and its fake-pattern count, never the look-alike names, with Accept and Switch off
    And a company the screening allows is a thread line, and the card stays as it was

  @unit
  Scenario: In watch, a flagged company is recorded and shown but holds nobody
    Given SIGN_UP_SCREENING is "watch"
    When a person creates a company the screening flags
    Then the screening is recorded on the "company" door
    And the account is not held

  @unit
  Scenario: An account staff accepted is not put back under review by a later company
    Given SIGN_UP_SCREENING is "enforce"
    And an operator accepted the account's review
    When the founder creates a company the screening flags
    Then the account is not under review
    And the company's screening and its fact say it is not waiting on review, so no card says it is

  @unit
  Scenario: A founder accepted while the company check waits on the decision model is not shown as held
    Given SIGN_UP_SCREENING is "enforce"
    And a founder's account waits on review and the company check is waiting on the decision model
    When an operator accepts the account before the model answers
    Then the company's attempt and its fact say it is not waiting on review, so no card says it is
    And the account is not under review

  @unit
  Scenario: A company renamed to a name its founder had screened within 30 minutes reuses that screening
    Given the founder's company "Northwind 7 Systems" was screened 10 minutes ago
    When the founder renames it to "northwind-7-systems", which folds to the same name
    Then that screening is reused: no attempt, fact, card or model call is added
    And the same name is screened anew after 30 minutes, or for another founder at once

  @unit
  Scenario: Renaming a company runs the same check
    When an organization admin renames a company to a name the screening flags
    Then the company-name check is asked with the admin and the new name
    And keeping the same name asks nothing

  @unit
  Scenario: A rename is still screened when a later step of the settings update fails
    Given an organization admin renames a company and switches trace sharing off
    When switching trace sharing off fails after the new name is stored
    Then the new name is still screened and the failure reaches the admin
    And a stored name that cannot be read is reported, and the submitted name is screened

  @unit
  Scenario: Every way to create a company asks the company-name check, and a failed check never stops the company
    When a person creates a company through onboarding or the organization switcher
    Then the company-name check is asked once with the founder and the company name
    And a check that fails is reported and the company is still created

  @unit
  Scenario: A company name is kept capped in the attempt store and never in the fact
    When a person creates a company with a 300-character name
    Then the attempt store keeps its first 200 characters
    And the screened fact holds no company name

  @unit
  Scenario: A held account renamed to an allowed company keeps Accept on offer
    Given SIGN_UP_SCREENING is "enforce"
    And a founder's account is held for a company name the screening flagged
    When the founder renames the company to a name the screening allows
    Then staff's review list shows the account under review with the held screening and its decision
    And Accept is still on offer

  @unit
  Scenario: An account erased while it is screened keeps no attempt and no review
    Given a company check, or an existing account's first gated call, is waiting on the decision model
    When the account is erased before the screening writes
    Then the screening deletes what it wrote, so no attempt or review names the account
    And every older attempt for the account's address goes too, linked or not
    And a failing review store does not stop the attempts going

  @unit
  Scenario: An account erased before its sign-up is linked keeps no attempt and no review
    Given a sign-up was screened and the door wrote its account
    When the account is erased before the door links the screening to it
    Then the link deletes what it wrote, so no attempt or review names the account

  # Refusals (ADR-223 decision 4). With SIGN_UP_SCREENING=enforce a sign-up the score or the
  # decision model refuses gets no account: every door answers the one refusal, code
  # "auth_sign_up_closed" with the words "Sign-ups are closed for now.", and gives no reason.
  # An invited address, or one an organization's own connection vouches for, is let in under
  # review instead. A decision model with no answer leaves the score's bands to decide, so an
  # outage never refuses anybody the score allows; on LangWatch Cloud they get in under review
  # (ADR-223 v26). watch and off refuse nobody, so switching
  # back to watch stops new refusals; accounts already switched off stay off until staff lift
  # them. A company refused in enforce switches its founder off through ADR-209's suspension
  # only where every organization they belong to is theirs alone; a founder who shares one
  # with other people stays under review for staff instead (ADR-223 v21).

  @unit
  Scenario: In enforce mode a refused sign-up sees that sign-ups are closed
    Given SIGN_UP_SCREENING is "enforce" and SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.9
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "refuse" decided by "model"
    And the sign-up is not allowed, so no account is written

  @unit
  Scenario: In enforce mode a score past the refuse band refuses the sign-up when the decision model gives no answer
    Given SIGN_UP_SCREENING is "enforce" and SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model gives no answer
    When "xkqzvbt4471@gmail.com", past the score's refuse band, signs up
    Then the screening records "refuse" decided by "score" and the sign-up is not allowed
    But "sam.jones@acme.io", whose score allows it, gets in, as an outage never refuses anybody

  @unit
  Scenario: In enforce mode an invited address the screening would refuse is let in under review
    Given SIGN_UP_SCREENING is "enforce" and SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.9
    And "xkqzvbtw@gmail.com" holds a pending invitation
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" and is under review
    And an address invited after its refusal is let in under review, even within the 30 minutes a refusal is reused

  @unit
  Scenario: Only enforce refuses, so switching back to watch lets a refused sign-up in again
    Given the decision model answers "refuse" with a refuse probability of 0.9
    When "xkqzvbtw@gmail.com" signs up with SIGN_UP_SCREENING "watch" and SIGN_UP_SCREENING_MODEL "enforce"
    Then the sign-up is allowed and the screening records "refuse"
    And with SIGN_UP_SCREENING "off" nothing is screened and nobody is refused

  @unit
  Scenario: The email door writes no account for a refused sign-up and answers that sign-ups are closed
    Given the screening refuses "xkqzvbtw@gmail.com"
    When "xkqzvbtw@gmail.com" opens the link and registers a password
    Then registration is refused with code "auth_sign_up_closed"
    And no account is written and nothing is linked

  @unit
  Scenario: The email door's address step sends the link to an address the screening would refuse
    Given the screening would refuse "xkqzvbtw@gmail.com"
    When "xkqzvbtw@gmail.com" asks for a sign-up link
    Then the address step answers that the link was sent, without asking the screening
    And the refusal is shown only after the link is opened, so an address cannot be tested for free

  @unit
  Scenario: Google, GitHub and SSO sign-ups the screening refuses create no account
    Given the screening refuses "xkqzvbtw@gmail.com"
    When "xkqzvbtw@gmail.com" signs up through GitHub
    Then the user-create hook refuses with code "auth_sign_up_closed", which the sign-in page shows
    And no account is written

  @unit
  Scenario: A sign-up an organization's own connection vouches for is let in, not refused
    Given the screening refuses "kim@acme.example"
    And a company SSO connection governs "acme.example"
    When "kim@acme.example" signs up through that connection
    Then the account is written, and its review holds it until staff decide

  @unit
  Scenario: The passkey door writes no account for a refused sign-up
    Given the screening refuses "someone@example.com"
    When "someone@example.com" finishes a passkey sign-up
    Then the ceremony is refused with code "auth_sign_up_closed"
    And no account is written and no sign-up is announced

  @integration
  Scenario: The sign-in page tells a refused sign-up that sign-ups are closed
    When the sign-in page is opened with the error "auth_sign_up_closed"
    Then it reads "Sign-ups are closed for now" and "No account was created.", and gives no reason

  @unit
  Scenario: In enforce mode a company the screening refuses switches its founder's account off
    Given SIGN_UP_SCREENING is "enforce" and SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.9
    When the founder "user_sam" creates the company "Northwind Traders"
    Then the account is under review at once
    And a refused fact holding the screening id and "user_sam" is recorded in the same write as the screened fact, ids only
    And when that write fails no attempt is kept, so the next company check screens again

  @unit
  Scenario: A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch
    Given the decision model answers "refuse" with a refuse probability of 0.9
    When a founder in an organization on a paid plan, or one staff accepted, creates a company in enforce
    And any founder creates one with SIGN_UP_SCREENING "watch"
    Then no refused fact is recorded and no account is switched off
    And a refused fact arriving after staff accepted the account switches nobody off
    And when whether staff accepted the founder cannot be read, the company is not checked and nothing is recorded
    And a paid seat taken after the screening began exempts the founder, at the write and when the switch-off runs

  @unit
  Scenario: A refused company switches the account off through ADR-209's suspension, as the sign-up screening
    When organization records that the screening refused "user_sam"'s company
    Then account-suspension suspends "user_sam" through its one operation, the actor named the sign-up screening with the screening id
    And the account is retired as the system's sign-up screening, not as any operator
    And a redelivered fact suspends nobody twice, even after a lift or an operator's own suspension
    And while an earlier lift is still restoring the account, the delivery is retried

  @unit
  Scenario: A company refusal leaves a founder who shares an organization with other people under review, not switched off
    Given the screening refused a company "user_sam" created, in enforce, while Sam's review waits
    And Sam is also an enabled member of a team organization other people share, with a virtual key attributed to Sam there
    When account-suspension receives the refusal
    Then Sam is not suspended: the account, the team membership and the key attributed there are left alone
    And Sam stays under review, held at the gated doors with the refused company, for staff to decide
    And a suspension the screening started stops at the first step that finds Sam sharing an organization, before it ran, while it ran or before a rerun
    And no step that starts after Sam is found sharing one retires the account, disables a membership or revokes a key
    And what one step changed while someone joined is left as it is, the shared organization named for staff on the suspension

  @unit
  Scenario: The accounts waiting on review can be read without screening anyone
    Given SIGN_UP_SCREENING "enforce"
    When the accounts waiting on review are read, one of them not yet linked to its screening
    Then the accounts enforce holds are named, and nobody is screened
    And nobody is named in watch, with screening off or with no verdict

  @unit
  Scenario: A failed read of who waits on review fails for its caller to retry
    Given SIGN_UP_SCREENING "enforce"
    When the accounts waiting on review cannot be read, or a waiting account's paid seat cannot
    Then the read fails rather than naming nobody, and the failure is reported once
    And the report names the failure's kind alone, never the database's own message, stack or cause

  @unit
  Scenario: An unlinked screening holds its account past the reuse window
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    When the accounts waiting on review are read after the reuse window
    Then the account is still named

  @unit
  Scenario: An allowed attempt settles an older unlinked one for the address
    Given SIGN_UP_SCREENING "enforce", an older unsure attempt never linked to its account
    And a newer allowed attempt for the same address that could not be linked either
    When the accounts waiting on review are read after the reuse window
    Then the account is not named

  @unit
  Scenario: Accept finds an account its unlinked screening holds by address
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    When Ops lists the account and an operator accepts it
    Then it is offered for Accept under that screening, found by the account's address
    And its accepted fact is recorded for that screening and the hold is settled

  # Every release of a hold is an accepted fact, so nurturing replays what the hold kept back.
  @unit
  Scenario: An allow that frees an unlinked screening's hold records its accepted fact
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    When its first gated door screens it again after the reuse window and the screening allows
    Then the unlinked screening's accepted fact is recorded, in the screening's name, before the account is freed

  @unit
  Scenario: A paid seat that frees an unlinked screening's hold records its accepted fact
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    And the account takes a seat in an organization on a paid plan
    When its first gated door screens it again after the reuse window, exempt by the paid seat
    Then the unlinked screening's accepted fact is recorded, in the screening's name, before the account is freed
    And the decision model is not asked

  @unit
  Scenario: A paid seat that frees a linked review's hold records its accepted fact
    Given SIGN_UP_SCREENING "enforce" and "user_sam" signed up and the screening put the account under review
    And the account takes a seat in an organization on a paid plan
    When a gated door asks for the account, or the accounts waiting on review are read for a mail
    Then the review's screening accepted fact is recorded, in the screening's name, and the hold is settled
    And a later gated door or read records it no second time, nor do two arriving together
    And an accept that cannot be recorded is reported, lets the paying account through and is tried again at the next read
    And in watch, where the hold kept nothing back, no accepted fact is recorded

  @unit
  Scenario: A paid seat that frees an unlinked screening's hold inside the reuse window records its accepted fact
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    And the account takes a seat in an organization on a paid plan
    When its first gated door answers again from that screening, inside the reuse window
    Then that screening's accepted fact is recorded, in the screening's name, before the account is freed
    And a later gated door records it no second time

  @unit
  Scenario: An unlinked screening that still holds its account inside the reuse window records no accepted fact
    Given SIGN_UP_SCREENING "enforce" and an unsure or refused sign-up that could not be linked to its account
    And the account holds no seat in an organization on a paid plan
    When its first gated door answers again from that screening, inside the reuse window
    Then the account is under review
    And no accepted fact is recorded and the screening stays open for staff

  @unit
  Scenario: An unlinked allow that frees an older unlinked screening's hold records its accepted fact once the account is screened
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    And a newer sign-up for the same address is allowed, and is not linked either
    When the account's first gated door screens it after the reuse window
    Then the older screening's accepted fact is recorded, in the screening's name, before the account is freed

  @unit
  Scenario: A company check that frees an unlinked screening's hold records its accepted fact
    Given SIGN_UP_SCREENING "enforce" and a sign-up under review that could not be linked to its account
    When the account creates a company and the company check allows it
    Then the unlinked screening's accepted fact is recorded, in the screening's name, before the account is freed

  @integration
  Scenario: Accept's replay reads the person's organizations with their stored sign-up answers
    Given a person enabled in two organizations, each storing its sign-up answers, and switched off in a third
    When the person's memberships are read for the replay on Postgres
    Then the two organizations are returned oldest first, each with its sign-up answers and the person's role
    And the organization the person is switched off in is left out

  @unit
  Scenario: The card says Refused in enforce and Would be refused in watch
    Given a sign-up the screening refused
    Then its card leads with "Refused" with SIGN_UP_SCREENING "enforce" and "Would be refused" with "watch"
    And a refused sign-up that was let in anyway leads with "Held", in red
