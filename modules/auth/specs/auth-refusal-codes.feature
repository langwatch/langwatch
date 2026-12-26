Feature: Auth refusals reach the browser under registered codes
  better-auth answers a refusal in its own vocabulary. As on main, the sign-in,
  sign-up, password-reset, email-verification and passkey endpoints re-answer
  the refusals whose cause we know as our handled errors, in the host's envelope
  at the handled error's own status, so the browser shows the registry's words.
  Causes a caller must not tell apart share one code.

  @unit
  Scenario: A wrong password on sign-in is refused as identity_sign_in_refused
    Given an account holding a password
    When somebody signs in to it with the wrong password
    Then the refusal is the handled error "identity_sign_in_refused" with status 401

  @unit
  Scenario: An address nobody holds is refused on sign-in exactly as a wrong password
    Given no account holds an address
    When somebody signs in with that address
    Then the refusal is the handled error "identity_sign_in_refused" with status 401

  @unit
  Scenario: Signing up with an address already registered is refused as email_already_registered
    Given an account holding an address
    When somebody signs up again with that address
    Then the refusal is the handled error "email_already_registered" with status 409

  @unit
  Scenario: Signing up with a password that is too short is refused as identity_password_rejected
    Given nobody holds an address
    When somebody signs up with it and a password shorter than the policy allows
    Then the refusal is the handled error "identity_password_rejected" with status 400

  @unit
  Scenario: A password reset link that will not spend is refused as identity_reset_link_invalid
    Given a password reset token nobody was issued
    When somebody resets a password with it
    Then the refusal is the handled error "identity_reset_link_invalid" with status 400

  @unit
  Scenario: An expired verification link is refused as identity_verification_expired
    Given the email verification endpoint refused with better-auth's expired token
    When the refusal is answered
    Then it is the handled error "identity_verification_expired" with status 410

  @unit
  Scenario: A passkey nobody holds is refused as identity_passkey_not_recognized
    Given the passkey endpoint refused with better-auth's unknown passkey
    When the refusal is answered
    Then it is the handled error "identity_passkey_not_recognized" with status 400

  @unit
  Scenario: A passkey already on the account is refused as identity_passkey_already_registered
    Given the passkey registration endpoint refused with better-auth's previously registered
    When the refusal is answered
    Then it is the handled error "identity_passkey_already_registered" with status 409

  @unit
  Scenario: A refusal on an endpoint main left untranslated keeps better-auth's code
    Given the password reset request endpoint refused with a better-auth code
    When the refusal is answered
    Then it keeps better-auth's code

  @unit
  Scenario: A refusal better-auth answers itself keeps better-auth's answer
    Given the password reset request endpoint refuses an address it cannot read
    When the refusal leaves better-auth
    Then the answer is better-auth's own, not the handled-error envelope

  @unit
  Scenario: A value the store cannot hold is refused as invalid on an auth endpoint
    Given an auth request whose text holds a character the database refuses
    When better-auth's read or write of it fails
    Then the refusal is the handled error "validation_error" with status 422

  @unit
  Scenario: A value the store cannot hold on a sign-in callback still lands on the error screen
    Given a sign-in callback whose text holds a character the database refuses
    When better-auth's read of it fails
    Then better-auth's own server error stands, which the door sends to the sign-in error screen

  @unit
  Scenario: A profile update whose name is not text is refused as a bad request
    Given a signed-in person
    When they update their profile with a name or image that is not text
    Then it is refused with status 400 and the code "VALIDATION_ERROR"
