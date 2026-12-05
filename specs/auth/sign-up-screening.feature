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
  # nobody. Unset, LangWatch Cloud watches and a self-hosted installation is off. The decision
  # model is LangWatch's hosted Jev classifier, asked one category question ("allow" or
  # "refuse") through instant-eval-judge's classify on JEV_API_KEY, within 2 seconds. It answers
  # refuse or allow with a probability. SIGN_UP_SCREENING_MODEL switches it: off never asks and
  # the score's bands decide; watch asks for every sign-up past the hard rules and records the
  # answer while the bands decide; enforce lets the answer decide, and no answer is unsure.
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

  @unit
  Scenario: In enforce, the decision model's allow lets a random-looking address in without review
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "allow" with a refuse probability of 0.2
    When "xkqzvbt4471@gmail.com" signs up
    Then the screening records "allow" decided by "model" with signals "random_address" and "numbered_suffix"
    And the screening is not under review

  @unit
  Scenario: In enforce, the decision model's refuse is recorded and watch mode still lets the person in
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model answers "refuse" with a refuse probability of 0.8
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "refuse" decided by "model"

  @unit
  Scenario: The decision model answers refuse at or above the refuse threshold and allow below it
    Given the refuse threshold is 0.6
    Then a refuse probability of 0.6 answers "refuse" and one of 0.59 answers "allow"
    And a verdict with a label and no probabilities reads as certain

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
  Scenario: A decision model that does not answer within 2 seconds leaves the address unsure
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model never answers
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model's answer is given up after 2 seconds and the classifier is told to stop
    And the sign-up is allowed
    And the screening records "unsure" decided by "model" with reason "model_timed_out"

  @unit
  Scenario: A decision model that fails answers unsure and never refuses
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the decision model fails, as on a 500 from the classifier
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "model" with reason "model_failed"
    And the failure is reported without the address or the name

  @unit
  Scenario: A rate-limited classifier leaves the address unsure
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the classifier skips the sign-up as rate limited
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "unsure" decided by "model" with reason "model_capped"

  @unit
  Scenario: Without the classifier key the decision model is unavailable
    Given SIGN_UP_SCREENING_MODEL is "enforce"
    And the deployment holds no JEV_API_KEY
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "unsure" decided by "model" with reason "model_unavailable"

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

  @unit
  Scenario: The decision model asks the hosted classifier on its own rate share, outside the customers' breaker
    When the sign-up screening asks the decision model
    Then instant-eval-judge's classify is called with the rate key "platform:signup.screening" and the one category question with options "allow" and "refuse"
    And with a 2-second stop signal and sends that do not count toward the classifier's breaker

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

  # Slice 2: #new-signups and staff review. A worker subscriber on the SignUpScreened fact posts
  # one card per screening through organization's existing sign-up announcement (same webhook,
  # same channel), coloured green for allow, amber for unsure and red for refuse. The repo has no
  # Slack interaction endpoint, so Accept and Switch off are links to the Ops pages where staff
  # act: Accept on the users page, Switch off on ADR-209's suspension page with its passkey.

  @unit
  Scenario: Each screened sign-up is posted once, coloured by its verdict
    Given SLACK_CHANNEL_SIGNUPS is configured
    When sign-ups are screened "allow", "unsure" and "refuse"
    Then #new-signups receives one card each, green, amber and red, from a worker subscriber on the screened fact
    And a redelivered screened fact posts nothing more

  @unit
  Scenario: The card says why in signal words and shows no more than today's post
    When "Sam Jones" signs up as "xkqzvbt4471@gmail.com" and is screened "refuse" with signals "random_address" and "numbered_suffix"
    Then the card reads "Random-looking address · Numbered suffix" beside the name, the address, the door and the screening id
    And it shows nothing else about the person

  @unit
  Scenario: Unsure and refused cards carry Accept and Switch off
    Given a sign-up screened "unsure" whose account is "user_sam"
    Then its card has an "Accept" button opening "/ops/users?q=user_sam&review=accept"
    And a "Switch off" button opening "/ops/suspensions?suspend=user_sam"
    And an allowed sign-up's card has neither

  @unit
  Scenario: Past 10 refusals in 15 minutes the rest wait for one digest
    When 13 sign-ups are screened "refuse" within 15 minutes
    Then the first 10 are posted on their own
    And the other 3 are held back
    And the next 15-minute digest posts one summary counting 3 refusals by signal, with no address
    And a second digest posts nothing

  @unit
  Scenario: Slack down never touches the sign-up, and the card is posted once it is back
    Given Slack refuses every post
    When a sign-up is screened "unsure"
    Then the sign-up goes on
    And the card is retried until Slack answers, then posted once; a redelivery after it was recorded posts nothing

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
    And the account is no longer under review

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
    Then the door refuses it with code "account_under_review" and the words "Your account is being reviewed; this unlocks shortly."

  @unit
  Scenario: Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account
    Given a REST route and a tRPC procedure marked spends, mintsCredential or sendsToUrl
    When a person whose account waits on review calls one
    Then the door asks about that person once per request and refuses the call
    And a person's own key is held as that person
    And an unmarked route, a sendsToUrl mark whose condition does not hold, and a system caller ask nothing

  @unit
  Scenario: A key with no person behind it is held while a member of its organization waits on review
    Given SIGN_UP_SCREENING is "enforce"
    And a free organization one of whose members waits on review
    When its project's own key, or another key no person owns, calls a route that spends, mints a credential or sends to a URL
    Then the door refuses it with code "account_under_review"
    And the same key still sends traces, as ingestion is never held
    And once staff accept the member, or in a paying organization, or outside enforce, the key is not held
    And tRPC answers no key at all: a call with no session is refused as unauthenticated

  @unit
  Scenario: Creating keys, saving a provider credential, webhooks and model calls carry their marks
    Then creating an API key, a virtual key, an ingestion key or an MCP token is marked mintsCredential
    And saving a model provider, a webhook endpoint or a webhook automation is marked sendsToUrl
    And model calls on the platform's keys, voice sessions and AI trace search included, are marked spends

  @unit
  Scenario: An account the screening allowed is never held
    Given SIGN_UP_SCREENING is "enforce"
    And "sam.jones@acme.io" signed up and the screening allowed it
    Then the account is not under review

  @unit
  Scenario: A sign-up the screening would refuse that still got in waits on review
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbt4471@gmail.com" signed up while refusals were not enforced
    Then the account is under review

  @unit
  Scenario: Watch mode holds nobody but still screens an account at its first gated door
    Given SIGN_UP_SCREENING is "watch"
    And an account "xkqzvbtw@gmail.com" made before screening existed
    When the account asks a gated door
    Then the account is not held
    And the screening records "unsure" on the "existing" door, linked to the account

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
  Scenario: An existing account the screening holds is posted as under review
    Given SIGN_UP_SCREENING is "enforce"
    And accounts made before screening reach their first gated door
    Then #new-signups gets an "Existing account under review" card, with Accept and Switch off, for each one held
    And an existing account the screening allowed is not posted

  @unit
  Scenario: An existing account in a paying organization is screened for the record but never held
    Given SIGN_UP_SCREENING is "enforce"
    And an account "xkqzvbtw@gmail.com" made before screening existed, a member of an organization on a paid plan
    When the account asks a gated door
    Then the screening records "unsure" on the "existing" door
    And the account is not under review

  @unit
  Scenario: Accept lifts the review hold, even when the attempt was already swept
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When an operator accepts the sign-up in Ops
    Then the account is not under review and its gated doors work again
    And an account whose attempt the daily sweep removed still gets its accepted fact and is freed

  @unit
  Scenario: The hold outlives the 90-day attempt sweep
    Given SIGN_UP_SCREENING is "enforce"
    And "xkqzvbtw@gmail.com" signed up, was put under review and was accepted 91 days ago
    When the daily sweep runs
    Then the account is still not under review and is not screened again

  @unit
  Scenario: A review read that fails holds nobody
    Given SIGN_UP_SCREENING is "enforce"
    And the review store is unreachable
    Then the account is not under review
    And the failure is reported

  @unit
  Scenario: Erasing an account deletes its review
    Given "xkqzvbtw@gmail.com" signed up and the screening put the account under review
    When the account is erased
    Then no review remains for the account

  @integration
  Scenario: The review and attempt stores keep the hold's promises on Postgres
    Given the account review store and the sign-up attempt store on Postgres
    Then an account's first stored review wins and a later one changes nothing
    And settling clears only a waiting review and says whether one was waiting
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
  Scenario: In enforce, a flagged company holds its founder's account and posts to #new-signups
    Given SIGN_UP_SCREENING is "enforce"
    And "sam.jones@acme.io" signed up and the screening allowed it
    When the founder creates a company the screening flags
    Then the account is under review
    And #new-signups gets a "Company under review" card naming the company and its look-alikes, with Accept and Switch off
    And a company the screening allows is not posted

  @unit
  Scenario: In watch, a flagged company is recorded and posted but holds nobody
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

  @unimplemented
  Scenario: In enforce mode a refused sign-up sees that sign-ups are closed
    Given SIGN_UP_SCREENING is "enforce"
    When "sam@mailinator.com" signs up
    Then the sign-up is refused with code "auth_sign_up_closed" and the words "Sign-ups are closed for now."
