@auth
Feature: A human check on sign-up
  On a deployment that sets TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, a sign-up confirmation
  link is sent only after a Cloudflare Turnstile challenge was passed, whatever the address already
  holds. That link is the only way to the single-use proof a password or passkey sign-up spends,
  so one check at the address step covers both (ADR-211). With either setting missing there is no
  challenge.

  # The service: the check comes before the address is looked up; the policy asks a new address only.

  @unit
  Scenario: A new address with a passed challenge is sent its confirmation link
    Given a deployment with both Turnstile keys set
    When a new address asks for its confirmation link with a token that passes the challenge
    Then the link is mailed

  @unit
  Scenario: A new address without a challenge token is refused before anything is sent
    Given a deployment with both Turnstile keys set
    When a new address asks for its confirmation link without a token
    Then the request is refused with "auth_sign_up_challenge_failed"
    And no link is mailed, the address is not looked up, and neither the sign-up policy nor the address budget is asked

  @unit
  Scenario: A new address whose challenge token fails is refused before anything is sent
    Given a deployment with both Turnstile keys set
    When a new address asks for its confirmation link with a token the challenge rejects
    Then the request is refused with "auth_sign_up_challenge_failed"
    And no link is mailed

  @unit
  Scenario: An address that already has an account and no passed challenge is refused as a new address is
    Given a deployment with both Turnstile keys set
    When an address with a confirmed account asks for a link without a token, or with one the challenge rejects
    And an address whose account awaits confirmation does the same
    Then each is refused with "auth_sign_up_challenge_failed", the same answer a new address gets
    And the answer does not reveal whether the address has an account
    And no link is mailed

  @unit
  Scenario: An address that already has an account and passes the challenge gets a new address's answer
    Given a deployment with both Turnstile keys set
    When an address with a confirmed account asks for a link with a token that passes the challenge
    Then it is answered as sent, as a new address is
    And it is mailed a sign-in notice instead of a link, after the sign-up policy admitted it
    When an address whose account awaits confirmation asks with a token that passes the challenge
    Then its link is mailed again, without asking the sign-up policy

  # The verifier: better-auth's own Turnstile check, never a hand-rolled siteverify.

  @integration
  Scenario: The challenge is verified by better-auth's own Turnstile verifier
    Given a siteverify endpoint that answers as Cloudflare does for its test secret keys
    When a token is verified with the always-pass secret
    Then it passes
    When a token is verified with the always-fail secret
    Then it fails
    When no token is offered
    Then it is missing, and siteverify is not called

  @integration
  Scenario: A challenge Cloudflare cannot answer fails the sign-up closed
    Given a siteverify endpoint that is down, or that cannot be reached at all
    When a token is verified
    Then the verifier answers that Cloudflare is unavailable, rather than passing
    And one error line is logged with a stable message an alert can key on
    And sign-up refuses the request with "auth_sign_up_challenge_unavailable" (503)

  @unit
  Scenario: A sign-up Cloudflare cannot check is answered 503 with its own code
    When auth refuses a sign-up request with "auth_sign_up_challenge_unavailable"
    Then the caller is answered 503 with that code, not a generic server error

  # The deployment: both keys turn the check on, through config and the secrets chain.

  @integration
  Scenario: A deployment with both Turnstile keys refuses a sign-up whose challenge fails
    Given auth installed with Cloudflare's always-fail test keys
    When a signed-out visitor asks for a new account's link
    Then the request is refused with "auth_sign_up_challenge_failed"
    And no link is mailed

  @integration
  Scenario: A deployment without both Turnstile keys asks for no challenge
    Given auth installed with no Turnstile keys, with only the site key, or with only the secret key
    When a new address asks for its confirmation link without a token
    Then the link is mailed

  @integration
  Scenario: A deployment with only one Turnstile key warns at boot
    Given auth installed with only the site key, or with only the secret key
    Then boot logs a warning that names the key that is missing
    And a deployment with both keys, or with neither, logs no such warning

  @unit
  Scenario: The sign-up request carries the challenge token to auth
    When a signed-out visitor asks for a confirmation link with a challenge token
    Then auth's new-account request receives that token

  @unit
  Scenario: The page learns the site key, and never the secret key
    Given a deployment that sets TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY
    Then the browser config carries the site key
    And no browser config field holds the secret key
    And a deployment without the site key carries none
    And a deployment with the site key alone carries none, so no widget shows that nothing checks

  @unit
  Scenario: The page's content security policy admits Cloudflare's challenge
    Then the policy lets the page load Cloudflare's challenge script and frame

  # The screens: one challenge on each address step that asks for a new account's link.

  @integration
  Scenario: The sign-up address step shows the challenge and sends its token
    Given the page carries a Turnstile site key
    When somebody signs up with a new address after the challenge returned a token
    Then the challenge is shown once on the address step
    And the confirmation request carries the token

  @integration
  Scenario: A refused challenge is explained and a fresh challenge starts
    Given the page carries a Turnstile site key
    When the server refuses the request with "auth_sign_up_challenge_failed"
    Then the screen explains it from the shared error copy
    And the challenge starts again, so the next try carries a fresh token

  @integration
  Scenario: A sign-up Cloudflare cannot check is told to try again shortly
    Given the page carries a Turnstile site key
    When the server refuses the request with "auth_sign_up_challenge_unavailable"
    Then the screen says sign-up checking is briefly unavailable, from the shared error copy
    And the challenge starts again, so the next try carries a fresh token

  @integration
  Scenario: Without a site key the sign-up screen shows no challenge
    Given the page carries no Turnstile site key
    When somebody signs up with a new address
    Then no challenge is shown and the request carries no token

  @integration
  Scenario: A link that no longer works asks for the challenge before a new link is sent
    Given the page carries a Turnstile site key
    When somebody asks for a new link from a link that no longer works
    Then the challenge is shown and the request carries its token

  @integration
  Scenario: Starting a sign-up from the sign-in screen asks for the challenge too
    Given the page carries a Turnstile site key
    When an address with no account is offered a sign-up on the sign-in screen
    Then the challenge is shown and the confirmation request carries its token

  @integration
  Scenario: Signing in to an existing account shows no challenge
    Given the page carries a Turnstile site key
    When somebody types their address on the sign-in screen
    Then no challenge is shown: the address step asks none
    And the password form's own check stays invisible unless Cloudflare asks for an interaction (turnstile-password-sign-in.feature)

  @unit
  Scenario: Other ways in, and adding a passkey while signed in, ask for no challenge
    Given a deployment with passkeys, two-step verification and federated sign-in on
    Then Better Auth mounts no captcha check on any of its routes
    So single sign-on, CLI device sign-in and a signed-in passkey add are untouched
    And social, OAuth and password sign-in are checked at the auth door instead (turnstile-provider-sign-in.feature, turnstile-password-sign-in.feature)
    And invitations are checked by organization instead (turnstile-invites.feature)
