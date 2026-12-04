Feature: Every sign-up is screened once, and watch mode records the verdict without refusing anyone
  As the LangWatch team fighting accounts opened in bulk on throwaway and random addresses
  I want every new account screened in layers before it is written
  So that a week of watch data shows what the screening would refuse before it refuses anyone

  # ADR-219. organization's screenSignUp runs beside checkSignUp, once per sign-up, at the last
  # check before each door writes the user: Better Auth's user-create hook (social and SSO),
  # the passkey door after verification, and credential registration on the email door.
  # Layers, in order: the let-in list; hard rules (throwaway, reserved and banned domains); the
  # score from one signal table; between the bands, the decision model. This slice ships watch
  # mode only: SIGN_UP_SCREENING=watch records each verdict as a SignUpScreened fact and the
  # address and name in the attempt store, and refuses nobody. Unset, LangWatch Cloud watches and
  # a self-hosted installation is off. Between the bands, the decision model is asked through
  # model-provider's platform operation (ADR-219 decision 6): the FAST platform model on the
  # platform's own key, a 2-second limit and 600 calls an hour. SIGN_UP_SCREENING_MODEL switches
  # it: off never asks, watch records its answer and leaves the address unsure, enforce lets its
  # answer decide. Unless a scenario says otherwise, SIGN_UP_SCREENING is "watch" and
  # SIGN_UP_SCREENING_MODEL is "enforce".

  @unit
  Scenario: A self-hosted installation does not screen unless SIGN_UP_SCREENING turns it on
    Given SIGN_UP_SCREENING is unset on a self-hosted installation
    When "sam@acme.io" signs up
    Then no screening is recorded

  @unit
  Scenario: LangWatch Cloud watches sign-ups when SIGN_UP_SCREENING is unset
    Given SIGN_UP_SCREENING is unset on LangWatch Cloud
    Then the screening mode is "watch"

  @unit
  Scenario: Watch mode lets a throwaway address in and records that it would be refused
    When "sam@mailinator.com" signs up
    Then the sign-up is allowed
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
    Then LangWatch Cloud asks the decision model in "watch" and a self-hosted installation does not ask it

  @unit
  Scenario: With the decision model off, an address between the bands is unsure and no model is asked
    Given SIGN_UP_SCREENING_MODEL is "off"
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model is not asked
    And the screening records "unsure" decided by "score" with signal "random_address"
    And the screening is under review

  @unit
  Scenario: In watch, the decision model's answer is recorded and the address stays unsure
    Given SIGN_UP_SCREENING_MODEL is "watch"
    And the decision model answers "allow" because "ordinary_identity"
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model is asked once
    And the screening records "unsure" decided by "score" with signal "random_address"
    And the screened fact records the model's answer "allow" and reason "ordinary_identity"
    And the screening is under review

  @unit
  Scenario: In enforce, the decision model's allow lets an address between the bands in without review
    Given the decision model answers "allow" because "ordinary_identity"
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "allow" decided by "model" with signal "random_address"
    And the screened fact records the model's answer "allow" and reason "ordinary_identity"
    And the screening is not under review

  @unit
  Scenario: In enforce, the decision model's refuse is recorded and watch mode still lets the person in
    Given the decision model answers "refuse" because "random_identity"
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "refuse" decided by "model" with reason "random_identity"

  @unit
  Scenario: An invited address the decision model would refuse is unsure and under review
    Given "xkqzvbt4471@gmail.com" holds a pending invitation
    And the decision model answers "refuse" because "random_identity"
    When "xkqzvbt4471@gmail.com" signs up
    Then the screening records "unsure" decided by "model" with signals "random_address", "numbered_suffix" and "invited"
    And the screening is under review

  @unit
  Scenario: A decision model that does not answer within 2 seconds leaves the address unsure
    Given the decision model never answers
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model's answer is given up after 2 seconds
    And the sign-up is allowed
    And the screening records "unsure" decided by "model" with reason "model_timed_out"

  @unit
  Scenario: A decision model that fails answers unsure and never refuses
    Given the decision model fails, as on a 429 from the provider
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "model" with reason "model_failed"
    And the failure is reported

  @unit
  Scenario: Past the hourly cap the decision model is not called and the address stays unsure
    Given the decision model's 600 calls for this hour are spent
    When "xkqzvbtw@gmail.com" signs up
    Then the screening records "unsure" decided by "model" with reason "model_capped"

  @unit
  Scenario: Without a platform key the decision model is unavailable and nothing is called
    Given the platform holds no key for the FAST platform model's provider
    When "xkqzvbtw@gmail.com" signs up
    Then no model call is made
    And the screening records "unsure" decided by "model" with reason "model_unavailable"

  @unit
  Scenario: The decision model is shown the door, the signals, and the address and name capped at 200 characters
    When "xkqzvbtw@gmail.com" signs up through the email door with a 300-character name
    Then the decision model is shown the door, the signal ids, the address and the first 200 characters of the name, as data
    And it may answer only "allow", "refuse" or "unsure" with one listed reason

  @unit
  Scenario: The decision model's call is traced with ids and enums only
    When the decision model answers "refuse" because "random_identity"
    Then a span records the door, the signal ids, the outcome, the answer and the reason
    And the span holds neither the address nor the name

  @unit
  Scenario: The decision model runs on the platform's own key, the FAST platform model and no project
    Given the platform holds its own Anthropic key, resolved through its secret handle
    When the sign-up screening asks the decision model
    Then the call goes through the execution proxy to "anthropic/claude-haiku-5-5" with that key, the deployment's base URL and no project

  @unit
  Scenario: The decision model's calls are capped per hour
    Given 600 decision model calls were made this hour
    When the sign-up screening asks once more
    Then no call reaches the provider and the answer is "capped"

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
    And when the decision model was asked, it also holds the model's answer and reason code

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

  # The review hold (ADR-219 decision 3). An account under review is held from every door marked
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
    And an unmarked route, a sendsToUrl mark whose condition does not hold, and a key with no owner ask nothing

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

  @unimplemented
  Scenario: In enforce mode a refused sign-up sees that sign-ups are closed
    Given SIGN_UP_SCREENING is "enforce"
    When "sam@mailinator.com" signs up
    Then the sign-up is refused with code "auth_sign_up_closed" and the words "Sign-ups are closed for now."
