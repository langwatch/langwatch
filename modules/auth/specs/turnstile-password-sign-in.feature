@auth
Feature: A human check before a password sign-in
  On a deployment that sets TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, a password sign-in reaches
  Better Auth only after the same Cloudflare Turnstile check sign-up and provider sign-in ask for
  (ADR-211, revision v6). The check sits at the auth door, before Better Auth's `/sign-in/email`
  looks the address or the password up, so a script posting passwords straight at the route is
  refused before any guess is tried. With either key missing (self-hosted installs, local stacks)
  there is no check and password sign-in works as it always did.

  # The door: the token rides in the x-turnstile-token header, as on a provider start.

  @unit
  Scenario: A password sign-in without a challenge token is refused
    Given a deployment with both Turnstile keys set
    When a password sign-in is posted without a challenge token
    Then it is refused with "auth_human_check_failed" (403)
    And Better Auth never sees the request, so no password is checked

  @unit
  Scenario: A password sign-in whose challenge token fails is refused
    Given a deployment with both Turnstile keys set
    When a password sign-in is posted with a token the challenge rejects
    Then it is refused with "auth_human_check_failed" (403)
    And Better Auth never sees the request

  @unit
  Scenario: A password sign-in with a passed challenge reaches Better Auth
    Given a deployment with both Turnstile keys set
    When a password sign-in is posted with a token that passes the challenge
    Then Better Auth answers it, and the token was checked with the caller's resolved address

  @unit
  Scenario: A password sign-in Cloudflare cannot check fails closed
    Given a deployment with both Turnstile keys set
    And siteverify cannot be reached
    When a password sign-in is posted with a token
    Then it is refused with "auth_human_check_unavailable" (503) rather than passing
    And Better Auth never sees the request

  @unit
  Scenario: Without both Turnstile keys a password sign-in works as before
    Given a deployment without both Turnstile keys
    When a password sign-in is posted without a token
    Then Better Auth answers it as it did before the check existed

  @unit
  Scenario: The steps around a password sign-in are not asked for a challenge
    Given a deployment with both Turnstile keys set
    When the second-step code, a password reset request, a password reset or a CORS preflight of the sign-in arrives without a token
    Then none of them is asked for a challenge

  # The deployment: both keys turn the door's check on through config and the secrets chain.

  @integration
  Scenario: An installed auth module with both Turnstile keys refuses a password sign-in without a passed check
    Given auth installed with Cloudflare's always-fail test keys
    When a password sign-in is posted with a token, or without one
    Then each is refused with "auth_human_check_failed"
    And with Cloudflare's always-pass test keys the sign-in carrying a token reaches the password check

  @integration
  Scenario: An installed auth module without both Turnstile keys checks a password without a token
    Given auth installed with no Turnstile keys, or only one of them
    When a password sign-in is posted without a token
    Then it reaches the password check

  # The screens: the log-in button and the sign-up's own sign-in take a fresh token each time.

  @integration
  Scenario: The log-in button sends a fresh challenge token with each password sign-in
    Given the page carries a Turnstile site key
    When somebody types their password and presses "Log in" twice
    Then each sign-in carries a token the challenge issued, a fresh one each time

  @integration
  Scenario: A password sign-in refused its human check is explained on the screen
    Given the page carries a Turnstile site key
    When the server refuses a password sign-in with "auth_human_check_failed"
    Then the screen explains it from the shared error copy, never the code

  @integration
  Scenario: Without a site key the log-in button sends no token
    Given the page carries no Turnstile site key
    When somebody types their password and presses "Log in"
    Then no challenge is shown and the sign-in carries no token

  @integration
  Scenario: Signing in right after creating a password account carries a challenge token
    Given the page carries a Turnstile site key
    When somebody creates their account with a password
    Then the sign-in that follows carries a token the challenge issued

  @integration
  Scenario: A new account whose first sign-in was refused retries only the sign-in
    Given the page carries a Turnstile site key
    And somebody created their account but its first sign-in was refused its human check
    When they press Create account again
    Then the account is not registered a second time
    And the password fields cannot be changed from the moment the account is being created
    And the sign-in is tried again with a fresh challenge token

  @unit
  Scenario: The auth client sends a password sign-in's token in the challenge header
    When a password sign-in is started with a challenge token, and another without one
    Then the first request carries the token in x-turnstile-token and the second carries no such header
