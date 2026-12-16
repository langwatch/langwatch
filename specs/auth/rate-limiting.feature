Feature: Per-key rate limiting is observable
  As an operator running LangWatch
  I want a rate limit being hit to leave an operational signal
  So that a spam-create or credential-stuffing run against an auth mutation is
  visible without grepping per-request logs

  # `rateLimit()` (`src/server/rateLimit.ts`) guards tRPC mutations that write
  # straight to the database and skip BetterAuth's own per-route limiter (e.g.
  # `user.register`, which does not go through `/api/auth/sign-up/email`). A
  # denial already changes the caller's own response; without a counter, an
  # attacker hammering one endpoint from a botnet of addresses and a genuine
  # limit never firing look identical from the outside — both are silent.
  #
  # `scope` is the segment of the key before its first ":" (keys look like
  # `auth.route:addr:<sha256>`) — the caller that chose the limit, never the
  # address or hash that follows it, so the label stays low-cardinality.

  Rule: A denial increments the counter, an allow does not

    @unit
    Scenario: An allowed call leaves the counter unmoved
      Given a rate limit with requests still under its window's max
      When a call is checked against it
      Then the call is allowed
      And the rate-limit-exceeded counter does not move

    @unit
    Scenario: A denied call increments the counter for its scope
      Given a rate limit already at its window's max
      When another call is checked against it
      Then the call is denied
      And the rate-limit-exceeded counter increments for the key's scope

    @unit
    Scenario: The Redis-backed path counts denials the same way as the in-memory path
      Given Redis answers a count already over the window's max
      When a call is checked against the rate limit
      Then the call is denied
      And the rate-limit-exceeded counter increments for the key's scope

  Rule: Asking for a confirmation link has a budget, per caller and per address

    # The one endpoint a signed-out visitor can use to make us send mail to an
    # address they have not proved they hold. Two budgets, because the two
    # abuses are different shapes: a script working through a list of
    # addresses, and any number of callers turning one stranger's
    # half-finished sign-up into a way to mail that stranger over and over.
    # Both refusals stop before the mail is attempted, which is the part that
    # costs somebody else something.

    @unit
    Scenario: Asking again and again for a confirmation link stops being answered
      Given a visitor asking for a confirmation link for a different address every time
      When that visitor's budget for the hour is spent
      Then the next request is refused and says how long to wait
      And no further mail is attempted for it

    @unit
    Scenario: A stranger's address cannot be mail-bombed through sign-up
      Given the same unconfirmed address is asked for from a new client each time
      When that address's budget for the hour is spent
      Then the next request for it is refused and says how long to wait
      And no further mail is attempted for that address

    # One run can spread over many addresses. A ceiling on every caller together bounds how
    # much mail that can make us send in an hour; it sits far above real sign-up traffic.
    # Only requests that passed every other check count towards it, so junk requests from
    # many addresses cannot spend it and lock real people out of signing up.
    @unit
    Scenario: Sign-up links for every caller together have an hourly ceiling
      Given callers from many addresses have together spent the hourly ceiling for confirmation links
      When another caller with budget of its own asks for a link
      Then the request is refused and says how long to wait
      And no mail is attempted for it

    @unit
    Scenario: A caller refused by its own budget does not spend the shared ceiling
      Given a caller whose own budget for the hour is spent
      When it asks for a confirmation link again
      Then the request is refused by its own budget
      And the ceiling shared by every caller is not counted

    @unit
    Scenario: A request refused by a sign-up check does not spend the shared ceiling
      Given a request that fails the human check, names a throwaway domain or has spent its address's budget
      When it asks for a confirmation link
      Then the request is refused for that reason
      And the ceiling shared by every caller is not counted

  Rule: A caller is counted by its IPv4 address, or by its IPv6 /64

    # A home connection or a cloud machine is handed a whole IPv6 /64, so counting each IPv6
    # address on its own would hand one caller billions of fresh budgets. Every front-door
    # budget keyed on the caller (route, sign-up link, sign-up form, invitations, the legacy
    # token check) counts the same way.

    @unit
    Scenario: Addresses in one IPv6 /64 share one budget
      Given two callers whose IPv6 addresses differ only in their last 64 bits
      When each asks the front door for something it meters
      Then both are counted against the same budget

    @unit
    Scenario: IPv6 addresses in different /64 networks keep their own budgets
      Given two callers whose IPv6 addresses differ inside their first 64 bits
      When each asks the front door for something it meters
      Then each is counted against its own budget

    @unit
    Scenario: An IPv4 caller keeps a budget of its own, however it is written
      Given a caller at "203.0.113.7", written plainly or as the IPv4-mapped "::ffff:203.0.113.7"
      When it asks the front door for something it meters
      Then it is counted as "203.0.113.7" alone

    @unit
    Scenario: A caller the process could not resolve shares the one unknown budget
      Given the process resolved no address for the caller
      When it asks the front door for something it meters
      Then it is counted against the budget every unresolved caller shares
