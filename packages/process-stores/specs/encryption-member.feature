Feature: The encryption member reads and writes main's sealed credentials

  Stored credentials cross releases in both directions (ADR-155): a value main
  sealed opens here, and a value sealed here opens on main after a rollback.
  main sealed AES-256-GCM as hex `iv:ciphertext:tag` under CREDENTIALS_SECRET,
  or NEXTAUTH_SECRET when CREDENTIALS_SECRET is unset, both read as 32 bytes of hex.
  A module may also derive a cipher for one purpose, keyed by HKDF-SHA256 from the
  deployment key, so what it seals never opens as a stored credential, nor the reverse.

  @unit
  Scenario: A value main sealed opens
    Given a credential sealed by main's own algorithm under the deployment key
    When a module decrypts it through the encryption member
    Then it reads the original plaintext

  @unit
  Scenario: A value sealed here opens on main
    Given a credential encrypted through the encryption member
    When main's own algorithm decrypts it under the same key
    Then it reads the original plaintext

  @unit
  Scenario: A value this branch once sealed in base64url still opens
    Given a credential sealed as base64url iv.tag.ciphertext under the deployment key
    When a module decrypts it through the encryption member
    Then it reads the original plaintext

  @unit
  Scenario: A value sealed under another key is refused without quoting it
    Given a credential sealed under a different key
    When a module decrypts it through the encryption member
    Then decryption throws an error that does not contain the sealed value

  @unit
  Scenario: A value in no known shape is refused without quoting it
    Given a stored value that is neither hex iv:ciphertext:tag nor base64url iv.tag.ciphertext
    When a module decrypts it through the encryption member
    Then decryption throws an error that does not contain the stored value

  @unit
  Scenario: The session secret keys the member when CREDENTIALS_SECRET is unset
    Given a process started with NEXTAUTH_SECRET and no CREDENTIALS_SECRET
    When a credential main sealed under NEXTAUTH_SECRET is decrypted through the encryption member
    Then it reads the original plaintext

  @unit
  Scenario: CREDENTIALS_SECRET keys the member when both are set
    Given a process started with both CREDENTIALS_SECRET and NEXTAUTH_SECRET
    When a credential main sealed under CREDENTIALS_SECRET is decrypted through the encryption member
    Then it reads the original plaintext

  @unit
  Scenario: A process with no encryption key still opens its stores
    Given a process started with neither CREDENTIALS_SECRET nor NEXTAUTH_SECRET
    When the process opens its stores and reads the encryption member
    Then the member is handed over rather than refusing the boot

  @unit
  Scenario: Using the encryption member without a key refuses by name
    Given a process started with neither CREDENTIALS_SECRET nor NEXTAUTH_SECRET
    When a module encrypts or decrypts through the encryption member
    Then the use is refused as the unconfigured encryption member

  @unit
  Scenario: Members under the same key open each other's values for the same purpose
    Given two encryption members built from the same deployment key
    When each derives a cipher for the same purpose
    Then each derived cipher opens the values the other sealed

  @unit
  Scenario: A derived cipher and its parent do not open each other's values
    Given an encryption member and the cipher it derives for a purpose
    When either opens a value the other sealed
    Then the value is refused as sealed under another key

  @unit
  Scenario: Ciphers derived for two purposes do not open each other's values
    Given an encryption member deriving ciphers for two different purposes
    When either opens a value the other sealed
    Then the value is refused as sealed under another key

  @unit
  Scenario: A derived cipher opens mid-rotation what the previous key derived for the same purpose
    Given the encryption member during a key rotation
    When its cipher for a purpose opens a value the previous key's cipher for that purpose sealed
    Then it reads the original plaintext

  @unit
  Scenario: A cipher derived without a key refuses each use by name
    Given a process started with neither CREDENTIALS_SECRET nor NEXTAUTH_SECRET
    When a module encrypts or decrypts through a cipher the encryption member derived
    Then the use is refused as the unconfigured encryption member
