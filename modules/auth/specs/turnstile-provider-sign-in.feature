@auth
Feature: A human check before a social or OAuth sign-in starts
  On a deployment that sets TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, a sign-in through Google,
  GitHub, GitLab, Microsoft, Auth0 or a generic OAuth provider starts only after the same
  Cloudflare Turnstile check email sign-up asks for (ADR-211, revision v5). The check sits at the
  auth door, before Better Auth's `/sign-in/social` and `/sign-in/oauth2` hand the browser to the
  provider, so it covers new and existing accounts alike. With either key missing there is no
  check. Organization single sign-on (`/sign-in/sso`), SAML and the CLI device flow are untouched.
  Password sign-in asks the same check at the same door (turnstile-password-sign-in.feature).

  # The door: the token rides in the x-turnstile-token header of the start request.

  @unit
  Scenario: A provider sign-in start without a challenge token is refused
    Given a deployment with both Turnstile keys set
    When a social or OAuth sign-in starts without a challenge token
    Then the start is refused with "auth_human_check_failed" (403)
    And Better Auth never sees the request, so no provider hand-off begins

  @unit
  Scenario: A provider sign-in start whose challenge token fails is refused
    Given a deployment with both Turnstile keys set
    When a social or OAuth sign-in starts with a token the challenge rejects
    Then the start is refused with "auth_human_check_failed" (403)
    And Better Auth never sees the request

  @unit
  Scenario: A provider sign-in start with a passed challenge reaches Better Auth
    Given a deployment with both Turnstile keys set
    When a social or OAuth sign-in starts with a token that passes the challenge
    Then Better Auth answers the start, and the token was checked with the caller's resolved address

  @unit
  Scenario: A provider sign-in start Cloudflare cannot check fails closed
    Given a deployment with both Turnstile keys set
    And siteverify cannot be reached
    When a social or OAuth sign-in starts with a token
    Then the start is refused with "auth_human_check_unavailable" (503) rather than passing
    And Better Auth never sees the request

  @unit
  Scenario: Without both Turnstile keys a provider sign-in starts as before
    Given a deployment without both Turnstile keys
    When a social or OAuth sign-in starts without a token
    Then Better Auth answers the start as it did before the check existed

  @unit
  Scenario: Only the provider sign-in starts are checked
    Given a deployment with both Turnstile keys set
    When a request reaches organization single sign-on, a provider callback, a SAML response or the session poll without a token
    Then none of them is asked for a challenge

  # The verifier: the same channel email sign-up uses, now told the caller's address.

  @integration
  Scenario: The challenge verifier sends the caller's address to Cloudflare when it has one
    Given a siteverify endpoint that answers as Cloudflare does for its test secret keys
    When a token is verified together with the caller's address
    Then siteverify is sent that address as remoteip
    When a token is verified without an address
    Then siteverify is sent no remoteip

  # The deployment: both keys turn the door's check on through config and the secrets chain.

  @integration
  Scenario: An installed auth module with both Turnstile keys refuses a provider sign-in without a passed check
    Given auth installed with Cloudflare's always-fail test keys and Google sign-in configured
    When a social sign-in starts with a token, or without one
    Then each start is refused with "auth_human_check_failed"
    And with Cloudflare's always-pass test keys the start carrying a token is handed to Google

  @integration
  Scenario: An installed auth module without both Turnstile keys starts a provider sign-in without a token
    Given auth installed with Google sign-in configured and no Turnstile keys, or only one of them
    When a social sign-in starts without a token
    Then it is handed to Google

  @unit
  Scenario: A provider sign-in refusal is answered with its own status and code
    When auth refuses a provider sign-in start with "auth_human_check_failed" or "auth_human_check_unavailable"
    Then the caller is answered 403 or 503 with that code, not a generic server error

  # The screens: every provider button takes a fresh token from an invisible challenge.

  @integration
  Scenario: A provider button sends a fresh challenge token with each sign-in start
    Given the page carries a Turnstile site key
    When somebody presses "Continue with Google" on the sign-in screen
    Then the start request carries the token the challenge issued
    And the challenge starts again, so a second press carries a fresh token

  @integration
  Scenario: A provider button pressed before the challenge answered waits for its token
    Given the page carries a Turnstile site key and the challenge has not issued a token yet
    When somebody presses a provider button
    Then the start waits for the challenge, and carries the token it issues

  @integration
  Scenario: A refused provider start is explained on the screen
    Given the page carries a Turnstile site key
    When the server refuses a provider sign-in start with "auth_human_check_failed"
    Then the screen explains it from the shared error copy
    And the next press carries a fresh token

  @integration
  Scenario: The sign-up screen's provider buttons carry the challenge too
    Given the page carries a Turnstile site key
    When somebody presses a provider button on the sign-up screen
    Then the start request carries the token the challenge issued

  @integration
  Scenario: Without a site key a provider button sends no token
    Given the page carries no Turnstile site key
    When somebody presses a provider button
    Then no challenge is shown and the start request carries no token

  @integration
  Scenario: The provider challenge is invisible unless Cloudflare asks for an interaction
    Given a Turnstile challenge rendered for provider sign-in
    Then Cloudflare is asked to show it only when it needs an interaction
