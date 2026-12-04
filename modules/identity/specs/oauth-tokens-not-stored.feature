Feature: Provider tokens from an OAuth or SSO sign-in are never stored
  As the LangWatch platform
  I need the access, refresh and ID tokens an identity provider hands back at sign-in
  to stay out of the database
  So that a read of the sign-in tables cannot hand anyone a working provider token

  # Nothing in LangWatch reads these tokens after the sign-in callback. The sign-in checks
  # (issuer, link evidence, callback evidence) read them from the callback itself, before the
  # account row is written. So the identity storage adapter writes null in their place on both
  # branches, and a background step clears what older releases stored.
  #
  # An older release still serving during the rollout reads a null token as "no token stored",
  # which is what it already sees for every password and passkey account, and signs in as before.
  # It still stores tokens while it serves, so the step waits until no older image is serving.

  @unit
  Scenario: A first OAuth sign-in on the legacy path stores no provider tokens
    Given a user whose sign-in still runs on the legacy path
    When better-auth links a Google account carrying access, refresh and ID tokens
    Then the stored account row holds no access, refresh or ID token
    And it still holds the provider, the subject and the granted scope

  @unit
  Scenario: A first OAuth sign-in on the identity path stores no provider tokens
    Given a finalized user on the identity path
    When better-auth links a Google account carrying access, refresh and ID tokens
    Then neither the credential row nor its legacy mirror holds an access, refresh or ID token
    And the account is listed with its provider and subject

  @unit
  Scenario: A returning sign-in clears the tokens an older release stored
    Given a user whose account row holds tokens an older release stored
    When the sign-in token refresh writes new access and refresh tokens
    Then the account row holds no access or refresh token afterwards

  @unit
  Scenario: An account write that names no token leaves the token columns alone
    Given an account write that only changes the token expiry
    When the adapter maps it to storage
    Then the write names no token column

  @integration
  Scenario: The background step clears the tokens older releases stored
    Given an Account row and an AccountCredential row holding access, refresh and ID tokens
    And an Account row with a password and no tokens
    When the clear-stored-oauth-tokens step runs
    Then no row holds an access, refresh or ID token
    And the password, subject, scope and updatedAt of every row are unchanged
    And the report counts both cleared rows

  @integration
  Scenario: A dry run of the step counts the rows and writes nothing
    Given an Account row and an AccountCredential row holding tokens
    When the clear-stored-oauth-tokens step runs as a dry run
    Then its report counts both rows as rows it would clear
    And both rows still hold their tokens

  @unit
  Scenario: The step run twice clears nothing the second time
    Given rows holding tokens that one run of the step has cleared
    When the step runs again
    Then it clears no row and saves no checkpoint

  @unit
  Scenario: An interrupted step resumes from its checkpoint totals
    Given a run of the step that saved a checkpoint after its first page and was aborted
    When the step runs again from that checkpoint
    Then it clears only the rows still holding tokens
    And its report adds them to the totals the checkpoint carried

  @unit
  Scenario: The step is a background step that waits for older images to go
    Given the identity module's declared migration steps
    Then "identity:clear-stored-oauth-tokens" is a background data step that needs old writers gone
