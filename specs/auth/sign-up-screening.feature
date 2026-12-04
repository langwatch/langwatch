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
  # a self-hosted installation is off. The decision model is a seam that answers unsure until
  # model-provider offers a platform operation (ADR-219 decision 6). Unless a scenario says
  # otherwise, SIGN_UP_SCREENING is "watch".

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

  @unit
  Scenario: A first and last name joined by a separator is not read as one random run
    When "mark.schmidt88@gmail.com" signs up
    Then the screening records "allow" decided by "score" with signal "numbered_suffix"

  @unit
  Scenario: Names with common consonant clusters, and digits between letters, are not read as random
    Then "markschmidt", "kirchschlager", "mattschwartz", "arthur.mkrtchyan" and "bcd123fgh" do not look random
    And "xkqzvbtw" and "xkqzvbt4471" still look random

  @unit
  Scenario: An address between the bands goes to the decision model, which answers unsure for now
    When "xkqzvbtw@gmail.com" signs up
    Then the decision model is asked once
    And the screening records "unsure" decided by "model" with signal "random_address"
    And the screening is under review

  @unit
  Scenario: A decision model that fails answers unsure and never refuses
    Given the decision model fails
    When "xkqzvbtw@gmail.com" signs up
    Then the sign-up is allowed
    And the screening records "unsure" decided by "model"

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

  @unimplemented
  Scenario: In enforce mode a refused sign-up sees that sign-ups are closed
    Given SIGN_UP_SCREENING is "enforce"
    When "sam@mailinator.com" signs up
    Then the sign-up is refused with code "auth_sign_up_closed" and the words "Sign-ups are closed for now."
