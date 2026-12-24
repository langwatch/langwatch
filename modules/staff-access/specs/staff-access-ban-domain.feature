Feature: An agent bans sign-up email domains after its operator approves them with a passkey
  An operator's agent may ask to ban one to 25 email domains from signing up. The request names
  the domains and the reason, the operator's passkey signs exactly those domains, and the approved
  session runs that one write and ends. The agent may read the banned list through an ops
  function; it may never unban. ADR-218, ADR-202, ADR-209.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key

  @unit
  Scenario: A ban-domain request names one to 25 domains and nothing else
    Given a request body for "signup:ban-domain" naming "spam-one.example", and one naming three domains
    Then each is a valid request
    And one without a domain, with 26 domains, with the same domain twice, with an organization, with functions, with people to suspend or with a second scope is refused as invalid
    And a request for any other scope naming a domain is refused as invalid

  @unit
  Scenario: The passkey signs every domain to ban
    Given a pending "signup:ban-domain" request naming "a.example" and "b.example"
    When the approval hash is computed for a request naming another domain, or one more or one fewer
    Then the hashes differ
    And naming the same domains in another order gives the same hash

  @integration
  Scenario: The approved session bans exactly the signed domains and ends
    Given Olivia approved a "signup:ban-domain" request naming "a.example" with her passkey
    When the agent posts "a.example" with the session's ops token
    Then "a.example" is banned, recorded with Olivia as the operator and "agent" as the way it came
    And the session is ended, with a trail row for the call

  @integration
  Scenario: A domain banned in Ops after approval does not spend the approval
    Given Olivia approved banning "a.example" and "b.example"
    And Pedro banned "a.example" on the Ops screen before the agent ran its ban
    When the agent posts both domains
    Then "b.example" is banned and "a.example" stays as Pedro banned it
    And the answer names "a.example" as already banned
    And the session ends after that one write

  @integration
  Scenario: An Ops ban landing while the agent's ban writes does not spend the approval
    Given Olivia approved banning "a.example" and "b.example"
    And Pedro bans "a.example" on the Ops screen just as the agent's ban writes
    When the agent posts both domains
    Then "b.example" is banned under the agent and "a.example" stays as Pedro banned it
    And the answer names "a.example" as already banned

  @integration
  Scenario: A body naming a domain the passkey did not sign is refused
    Given Olivia approved a "signup:ban-domain" request naming "a.example" with her passkey
    When the agent posts "b.example" with the session's ops token
    Then it is refused with "staff_ban_domain_mismatch"
    And nothing is banned

  @integration
  Scenario: A second write on the same session is refused as ended
    Given Olivia approved a "signup:ban-domain" request naming "a.example" and the agent posted it
    When the agent posts "a.example" again with the same ops token
    Then it is refused as revoked

  @integration
  Scenario: Only a ban-domain session reaches the ban route
    Given a redeemed "ops:read" session
    When it posts a domain to the ban route
    Then the door refuses it and nothing is banned

  @integration
  Scenario: An agent has no way to unban a domain
    Then no staff access scope, door permission or route removes a banned domain

  @integration
  Scenario: An approved agent reads the banned domains through an ops function
    Given "spam-one.example" is banned
    And a redeemed "ops:read" session approved for the function "signup.banned_domains"
    When the agent calls the function
    Then it answers "spam-one.example" with its reason, the operator and the way it came

  @integration
  Scenario: The approval page shows the domains to ban
    Given a pending "signup:ban-domain" request naming "a.example" and "b.example"
    Then Olivia's approval page lists both domains beside the reason
    And it says the agent cannot ban any other domain with this approval, nor unban

  @integration
  Scenario: The other operators' approval mail names the domains to ban
    Given a pending "signup:ban-domain" request naming "a.example" and "b.example"
    When Olivia approves it
    Then Pedro's mail names "a.example, b.example" as the sign-up domains to ban
    And it says a ban refuses new sign-ups across the installation, not an ops read

  @integration
  Scenario: The approval signs the domains as the ban will store them
    Given an agent asks to ban "*.Spam-One.example.", "SPAM-ONE.EXAMPLE" and "b.example"
    Then the request signs "spam-one.example" and "b.example"
    And Olivia's approval page shows those names, as they will be banned

  @integration
  Scenario: A request naming a domain the ban would refuse is refused before approval
    Given "already.example" is banned
    When an agent asks to ban "fine.example" with "com", "co.uk", "spam_one.example", "already.example" or "gmail.com"
    Then the request is refused with "banned_email_domain_bare_suffix", "banned_email_domain_invalid", "banned_email_domain_duplicate" or "banned_email_domain_mail_provider"
    And no approval is asked for, so none is spent on a domain that cannot be banned

  @integration
  Scenario: The CLI asks one approval naming the domains and bans them
    When the agent runs "langwatch ops ban-domain a.example b.example --reason 'Sign-up wave'"
    Then it asks one "signup:ban-domain" approval naming both domains
    And once approved it posts exactly those domains with the ops token and prints them as banned

  @integration
  Scenario: The CLI says which signed domains were already banned
    Given "a.example" was banned in Ops after Olivia approved banning "a.example" and "b.example"
    When the agent runs the ban
    Then the CLI prints "Banned: b.example"
    And it prints that "a.example" was already banned
    And when every signed domain was already banned it prints only that line

  @integration
  Scenario: The CLI refuses a ban-domain with no reason or no domain before asking
    When the agent runs "langwatch ops ban-domain a.example" with no reason, or with no domain
    Then it fails with a validation error and asks for no approval

  @integration
  Scenario: The CLI lists the banned domains through the ops session
    Given a live ops session approved for "signup.banned_domains"
    When the agent runs "langwatch ops banned-domains"
    Then it prints each banned domain with who banned it, when and how

  @integration
  Scenario: The CLI says when the banned list it printed is not complete
    Given a live ops session approved for "signup.banned_domains"
    And more domains are banned than one page holds
    When the agent runs "langwatch ops banned-domains"
    Then it says how many of how many it showed and that the Ops screen lists them all

  @integration
  Scenario: The CLI refuses to unban for an agent
    When the agent runs "langwatch ops unban-domain spam-one.example"
    Then it fails, says to unban from the Ops screen and calls no server
