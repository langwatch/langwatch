Feature: One sign-up card per person in #new-signups

  Every sign-up event for one person, keyed by their inbox, lands on one Slack message that is
  redrawn from its stored state and carries its history in a thread (ADR-228). The card is two
  short lines and the buttons its verdict calls for, printed once, in one look for every story.

  Background:
    Given the sign-up card for a person is drawn from its state

  @unit
  Scenario: An allowed Google sign-up reads Allowed with its door and why, and an Ops button
    When "noor.haddad@acme.example" signs up with Google and the screening allows with no warning signs
    Then the card reads "✅ *Allowed* · noor.haddad@acme.example" then "Google · No warning signs"
    And its one button is "Ops"
    And its bar is green

  @unit
  Scenario: A company series holds the card with the pattern count, never the names
    Given "jordan.mvx@acme.example" was allowed at the email door
    When their company "acme52116" is held because 37 earlier companies follow its pattern
    Then the card reads "⚠️ *Held* · jordan.mvx@acme.example" then "Email · acme52116 · fake pattern ×37"
    And its buttons are "Accept" and "Switch off"
    And no earlier company name appears on it

  @unit
  Scenario: A company check that lets the company through names no fake pattern
    Given "sam@mail.example" was allowed and their company "acme2" follows an earlier pattern
    When the series check lets "acme2" through
    Then the card names "acme2" with no fake pattern count
    When an earlier check of "acme2" held it with a count and a later check lets it through
    Then the count is gone from the card

  @unit
  Scenario: When the AI judge decided, the card names it with its confidence
    When the AI judge refuses "dana.pierce.88@acme.example" at the Google door with a refuse probability of 0.93
    Then the card reads "⛔ *Refused* · dana.pierce.88@acme.example" then "Google · AI 93% fake · No account"
    And it has no buttons
    And an old account the judge flags reads "🚨 *Held*" then "Old account · AI 93% fake", with a red bar

  @unit
  Scenario: A card held because the AI check could not answer says so
    When "sam.jones@acme.example" signs up at the email door and is held in enforce because the AI check gave no answer
    Then the card reads "⚠️ *Held* · sam.jones@acme.example" then "Email · AI check could not answer, so the account is held"
    And its buttons are "Accept" and "Switch off"
    And a warning sign the address carries is named first
    But an account its warning signs hold by themselves names only those, whether the AI check answered or not

  @unit
  Scenario: A banned domain is called banned on the card, and the person sees the usual refusal
    When "sam@acme-banned.example" signs up and the domain is banned
    Then the sign-up policy refuses with reason "banned_domain"
    And the person still sees the "auth_sign_up_disposable_email" refusal
    And the card reads "Email · Banned domain · No account"
    And a throwaway domain still reads "Trash email"

  @unit
  Scenario: Words are printed once
    When any coloured notice is posted
    Then the message has no top-level text beside its bar
    And the attachment's fallback carries the words for notifications

  @unit
  Scenario: The address is shown once
    When "riley.chen@mailbox.example" signs up with the name "riley.chen@mailbox.example"
    Then the card names the address once and no name

  @unit
  Scenario: Every event for one person edits one message and adds one thread line
    Given the Slack bot and the signups channel id are configured
    When "jordan.mvx@acme.example" is allowed, creates company "acme52116", and the company is held
    Then #new-signups holds one message for them, drawn as held
    And its thread reads "Allowed", "Company acme52116" and "Held"

  @unit
  Scenario: A thread line shows its own time only when it was delivered late
    Given Slack already shows when each thread line was posted
    When a line is posted within two minutes of its event
    Then the line reads only its words, so the time is not printed twice
    When a line is posted more than two minutes after its event, as a late delivery is
    Then the line starts with the event's own day and time, in each reader's zone

  @unit
  Scenario: The same event twice leaves the same message and the same thread
    Given a person's card was posted for their screening
    When the same screening event is delivered again
    Then the message is drawn the same and its thread gains no line

  @unit
  Scenario: Events in any order leave the same card
    When a person's allowed, company and held events arrive in every order
    Then each order leaves the same verdict, chips and thread lines

  @unit
  Scenario: A crash after Slack's OK does not leave a second message
    Given Slack posted a person's card and the save after it failed
    When the event is delivered again
    Then the card is found in the channel by its key and adopted, not posted again
    And a thread line posted before a crash is found in the thread and not posted again

  @unit
  Scenario: Slack down never touches the sign-up, and the card is posted once it is back
    Given Slack refuses every call
    When a sign-up is refused at the front door
    Then the sign-up answer is unchanged
    And the card event is retried until Slack answers, then posted once

  @unit
  Scenario: Google and passkey refusals are posted like the email door's
    When "xo4rstqd@trash-mail.example" is refused at the Google door and at the passkey door
    Then one card reads "⛔ *Refused* · xo4rstqd@trash-mail.example" then "Google, Passkey · Trash email · No account"
    And asking the policy three times for one sign-up adds one thread line

  @unit
  Scenario: A rate limit or a failed human check reaches the person's card
    When auth refuses "morgan@temp-mail.example" for failing the human check
    Then auth records a blocked sign-up fact holding no address
    And organization reads the address once from auth and posts the card "Email · Failed the human check · No account"

  @unit
  Scenario: A second sign-up for the same inbox is a thread line, not a new card
    Given "riley.chen@mailbox.example" has a card
    When "riley.chen+lw1@mailbox.example" and then "riley.chen+lw2@mailbox.example" try to sign up
    Then the card reads "Email · No warning signs · 2 alias tries"
    And its thread gains "Same inbox: riley.chen+lw1@mailbox.example" and "Same inbox: riley.chen+lw2@mailbox.example"
    And an alias try for an inbox with no card opens one

  @unit
  Scenario: A new organisation is a chip and a thread line, not its own post
    Given "noor.haddad@acme.example" was allowed
    When onboarding creates the organisation "Haddad Labs"
    Then no new-organisation post goes to #new-signups
    And the card reads "Google · No warning signs · Haddad Labs" and its thread gains "Company Haddad Labs"

  @unit
  Scenario: A join by invitation is a line on the person's card
    When a person joins an existing organisation by invitation
    Then their card's thread gains "Joined" with the organisation's name, and no join post goes to #new-signups
    And a join through SSO posts nothing to #new-signups on its own

  @unit
  Scenario: A join through SSO is a line on the person's card
    When single sign-on admits "kim@acme.example" to the organisation "ACME"
    Then their card's thread gains "Joined" with "ACME"
    And a later sign-in that already holds the membership adds no line

  @unit
  Scenario: A refusal that stands is one Refused line, recorded after the door's final decision
    When the Google door refuses "stranger@example.com" and no organisation's connection vouches for it
    Then the card gains one Refused line naming the Google door

  @unit
  Scenario: A refusal an organisation's own SSO connection overrides leaves no Refused line
    Given ACME's own SSO connection governs "sam@acme.example"
    When the sign-up policy refuses the address but the connection lets the sign-up in
    Then no Refused line reaches the card

  @unit
  Scenario: Accept and Switch off redraw the card
    Given a held card for "user_jordan"
    When an operator accepts the sign-up
    Then the card reads "✅ *Accepted*" with an "Ops" button and its thread gains "Accepted"
    And a switched-off account's card reads "⛔ *Switched off*"

  @unit
  Scenario: Past 10 refusals in 15 minutes the rest wait for one digest
    When 13 people are refused within 15 minutes, at the front door or by the screening
    Then the first 10 get their own card
    And the other 3 wait, and the next digest posts one summary counting 3 refusals, with no address
    And a summary that holds real refusals and watch mode's would-be refusals counts each apart
    And a held refusal delivered again after the window posts nothing
    And a held person's later non-refusal event posts their card, refusal line included

  @unit
  Scenario: With no bot configured the same card goes through the webhook
    Given only SLACK_CHANNEL_SIGNUPS is configured
    When a person is allowed and later held
    Then the webhook posts the card when it is first shown and again when the verdict changes
    And no thread line is posted

  @integration
  Scenario: Erasing a person tombstones their card, and cards are swept with the attempts
    Given a card for "user_sam"
    When the account is erased
    Then the card is a tombstone with no address, details or message
    And a late claim for its inbox or its account is refused
    And a card older than 90 days is swept

  @unit
  Scenario: A card's events expire from the event log with the cards, after 90 days
    Given a card's events in the event log
    Then they are stamped with the same 90 days as the card rows
    And none of them is kept forever

  @unit
  Scenario: Erasing an account finds its refusal card even when screening was off
    Given screening is off and "kim@acme.example" was refused, so its card names no account
    When a door creates an account for "kim@acme.example"
    And the account is erased before its created fact is handled
    Then the card row is a tombstone holding no address

  @unit
  Scenario: Two accounts on one inbox share a card, and erasing one leaves only the other
    Given "riley@mailbox.example" and the invited "riley+qa@mailbox.example" are two accounts on one inbox
    When the first account is allowed and the second account's screening holds it
    Then the card's Accept, Switch off and Ops buttons act on the second account
    When the second account is erased
    Then the card stays live and linked to the first account only
    And nothing of the second account is left on the card row, its state or its Slack message
    And the second account's thread replies are deleted from Slack
    And the card's verdict and reason are the first account's own again
    And an event of the second account still queued, or a lane that read the card before, changes nothing
    And a later event for the second account is refused, and one for the first account still lands
