Feature: An agent acts on accounts and sign-up domains for a time-boxed lease its operator approved
  One passkey approval of "ops:lease" gives the agent a lease of 1 to 8 hours. Within it the agent
  may suspend new, unpaid, sole-member accounts and ban sign-up email domains no established
  account uses, as often as the per-hour caps allow, with no second approval. It never unsuspends
  or unbans. The one-write scopes keep ending their session. ADR-219, ADR-209, ADR-218, ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key

  @unit
  Scenario: A lease request is approved alone and names no target
    Given a request body for "ops:lease" with a reason and a lease of 240 minutes
    Then it is a valid request
    And one with a second scope, an organization, people to suspend or domains to ban is refused as invalid
    And a lease of 59 or 481 minutes is refused as invalid
    And a lease length on any other scope is refused as invalid
    And a lease request with no length asks for 60 minutes

  @unit
  Scenario: A lease request names only the functions a lease reaches
    Given a request for "ops:lease" naming "signups.recent", "signup.banned_domains" and "users.find"
    Then the functions are accepted
    And a lease request naming "org.snapshot" or "billing.subscriptions" is refused for its scope

  @unit
  Scenario: The passkey signs the lease length
    Given a pending "ops:lease" request for 240 minutes
    When the approval hash is computed for the same request at 60 minutes
    Then the hashes differ
    And the hash of a request of any other scope is the same as before this change

  @integration
  Scenario: The approval page shows the lease length and the mail names it
    Given Olivia's agent asked for an "ops:lease" lease of 240 minutes
    When Olivia opens the approval page
    Then it shows the lease of 240 minutes
    And the mail to Olivia names the lease length

  @integration
  Scenario: The lease starts at redeem and lasts the approved length
    Given Olivia approved an "ops:lease" request of 240 minutes
    When the agent redeems it
    Then it gets an ops token and no organization key
    And the session ends 240 minutes after the redeem

  @integration
  Scenario: The door answers a lease the two write permissions and nothing else new
    Given a redeemed "ops:lease" session
    Then the door permits "opsSuspend:create" and "opsBanDomain:create"
    And it refuses "opsRead:view" and "opsCopy:create"

  @integration
  Scenario: One lease suspends accounts in several calls with no second approval
    Given Olivia approved and the agent redeemed an "ops:lease" lease
    And Sam and Tom each signed up an hour ago into an organization of their own with no subscription
    When the agent suspends Sam, and then in a second call suspends Tom
    Then both are suspended, each naming the agent, Olivia and the lease's request
    And the lease is still live, with one trail row per call

  @integration
  Scenario: One lease bans domains in several calls with no second approval
    Given a redeemed "ops:lease" lease
    And no account on "a.example" or "b.example" is older than 48 hours
    When the agent bans "a.example", and then in a second call bans "b.example"
    Then both are banned, each recorded with Olivia, "agent" and the lease's request
    And the lease is still live

  @unit
  Scenario: A lease refuses an account older than 48 hours
    Given Rita's account was created 49 hours before the call
    When the agent suspends Rita on a lease
    Then Rita is refused with "staff_lease_account_not_recent" and nothing about her changes
    And an unknown user id is refused with the same code

  @unit
  Scenario: A lease refuses an account in an organization with another member
    Given Sam signed up an hour ago and Pedro is a member of Sam's organization, enabled or not
    When the agent suspends Sam on a lease
    Then Sam is refused with "staff_lease_account_shared" and nothing about him changes
    And when the members cannot be read he is refused with the same code

  @unit
  Scenario: A lease refuses an account whose organization has a pending invite
    Given Sam signed up an hour ago alone and invited a colleague who has not joined yet
    When the agent suspends Sam on a lease
    Then Sam is refused with "staff_lease_account_shared"
    And so is an account another organization has an open invite for

  @unit
  Scenario: A lease refuses an account in an organization with any subscription
    Given Sam signed up an hour ago and his organization has a cancelled subscription
    When the agent suspends Sam on a lease
    Then Sam is refused with "staff_lease_account_paying"
    And an organization on a plan that is not free is refused with the same code
    And when billing or the plan cannot answer for his organization he is refused with the same code

  @unit
  Scenario: A lease refuses an account on a domain an established team uses
    Given Sam signed up an hour ago alone as "sam@acme.example" and an account on "acme.example" is 72 hours old
    When the agent suspends Sam on a lease
    Then Sam is refused with "staff_lease_account_domain_in_use"
    And an account on a consumer mail provider is not refused for its domain

  @unit
  Scenario: A lease never suspends again an account a person lifted
    Given Sam signed up an hour ago alone, was suspended, and Pedro lifted it in Ops
    When the agent suspends Sam on a lease
    Then Sam is refused with "staff_lease_account_suspended_before" and stays signed in

  @integration
  Scenario: A refused account does not stop the others in the call
    Given Sam signed up an hour ago alone and Rita's account is 49 hours old
    When the agent suspends Sam and Rita in one call on a lease
    Then Sam is suspended and Rita is refused with "staff_lease_account_not_recent"
    And the call's trail row names both Sam and Rita

  @unit @integration
  Scenario: A lease suspends a domain's new accounts one by one, then bans the domain
    Given Sam and Tom signed up an hour ago, each alone, as "sam@acme.example" and "tom@acme.example"
    When the agent suspends Sam, then Tom, then bans "acme.example" on one lease
    Then Sam and Tom are suspended and "acme.example" is banned
    But an account on "acme.example" that a person lifted still refuses the ban

  @unit
  Scenario: A lease refuses a domain an established account uses
    Given an account on "mail.acme.example" was created 49 hours ago
    When the agent bans "acme.example" on a lease
    Then "acme.example" is refused with "staff_lease_domain_established" and nothing is banned

  @unit
  Scenario: A lease refuses a domain a paying or shared organization's account uses
    Given every account on "acme.example" signed up today and one is in an organization with a subscription
    When the agent bans "acme.example" on a lease
    Then "acme.example" is refused with "staff_lease_domain_in_use" and nothing is banned

  @unit
  Scenario: The domain guard sees subdomains, Unicode names and busy domains
    Given an account on "team.acme.example" or on the Unicode form of an internationalised domain is 49 hours old
    When the agent bans the parent domain or the domain's ASCII form on a lease
    Then it is refused with "staff_lease_domain_established"
    And so is a ban of "eu.acme.example" or a suspend of "sam@eu.acme.example" when that account is on "acme.example"
    And a domain more than 25 accounts use is refused with the same code, for a ban and a suspend

  @integration
  Scenario: A lease refuses what the ban itself refuses, domain by domain
    When the agent bans "gmail.com", "co.uk" and "c.example" in one call on a lease
    Then "gmail.com" is refused as a mail provider and "co.uk" as a public suffix
    And "c.example" is banned

  @integration
  Scenario: A call names one to ten targets
    Then a lease suspend or ban naming 11 targets is refused as invalid before any write

  @integration
  Scenario: A lease stops at its hourly cap
    Given a lease whose calls named 30 accounts in the last hour
    When the agent suspends one more account
    Then the call is refused with "staff_lease_cap_reached" and nothing changes
    And the domains cap is 12 an hour, counted apart from the accounts, so a 13th domain is refused

  @integration
  Scenario: Two calls at once cannot both take the last slot of the cap
    Given a lease with room for 5 more accounts this hour
    When two calls naming 5 accounts each run at once
    Then exactly one of them runs and the other is refused with "staff_lease_cap_reached"

  @integration
  Scenario: A revoked lease writes nothing
    Given a redeemed "ops:lease" lease that Pedro revoked on /ops/agents
    When the agent suspends an account or bans a domain with its ops token
    Then it is refused as revoked and nothing changes

  @integration
  Scenario: A revoke during a call stops the rest of the call
    Given a lease call naming Sam and Tom
    When Pedro revokes the lease after Sam is suspended and before Tom is
    Then Tom is answered as refused with "staff_access_revoked" and stays signed in

  @integration
  Scenario: An expired lease writes nothing
    Given a redeemed "ops:lease" lease past its length
    When the agent suspends an account with its ops token
    Then it is refused as expired and nothing changes

  @integration
  Scenario: A one-write approval still ends after its one write
    Given Olivia approved an "account:suspend" request naming Sam and the agent posted it
    When the agent posts Sam again with the same ops token
    Then it is refused as revoked

  @integration
  Scenario: The agent reads recent sign-ups with what a lease may do to each
    Given Sam signed up an hour ago alone, and Pedro shares an organization with Tom who signed up today
    When the agent calls "signups.recent" for the last 24 hours on a lease
    Then it answers Sam and Tom newest first with email, creation time and organizations
    And Sam's guard answer is null and Tom's is "staff_lease_account_shared"
    And a window over 48 hours is refused as invalid input

  @integration
  Scenario: The CLI asks for a lease with a duration
    Given a requester key on this machine
    When the agent runs "langwatch ops access request --scope ops:lease --duration 4h --reason <text> --wait"
    Then the request asks for 240 minutes and names the lease's read functions
    And once approved the lease is kept in the private session file
    And a duration under 1h or over 8h is refused before any request is made

  @integration
  Scenario: The CLI suspends and bans on a live lease without a new approval
    Given a live "ops:lease" session file
    When the agent runs "langwatch ops suspend <id>" and then "langwatch ops ban-domain a.example"
    Then each posts on the lease's ops token and no approval request is made
    And with no live lease the commands ask for a one-write approval as before
