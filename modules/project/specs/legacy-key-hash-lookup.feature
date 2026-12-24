Feature: A legacy project key is found by its hash
  A legacy project key (`Project.apiKey`) is a credential. To stop the database holding it in a
  form a reader can replay, every live key also gets a SHA-256 digest on `Project.apiKeyHash`, and
  the door looks the key up by that digest. This release still keeps the plaintext column, so
  an older release serving on the same schema, or one rolled back to, keeps authenticating every
  key. A later release replaces the plaintext with a value that holds no secret once old writers
  are gone (expand, migrate, contract).

  Background:
    Given project "P1" whose legacy key is "sk-lw-p1"

  @integration
  Scenario: A key with its digest stored is found by the digest
    Given P1's digest is stored
    When the door looks up "sk-lw-p1"
    Then it answers P1

  @integration
  Scenario: A key written before digests existed is found and gets its digest
    Given P1 has no digest, as an older release wrote it
    When the door looks up "sk-lw-p1"
    Then it answers P1
    And P1's digest is stored

  @integration
  Scenario: A key nobody holds answers nothing
    When the door looks up "sk-lw-unknown"
    Then it answers no project

  @integration
  Scenario: An archived project's key answers nothing
    Given P1's digest is stored
    And P1 is archived
    When the door looks up "sk-lw-p1"
    Then it answers no project

  @integration
  Scenario: A digest an older release left behind after rotating the key is refused and cleared
    Given P1's digest is stored
    And an older release rotated P1's key to "sk-lw-p1-new" without touching the digest
    When the door looks up "sk-lw-p1"
    Then it answers no project
    And P1 holds no digest of "sk-lw-p1" any more
    And looking up "sk-lw-p1-new" answers P1

  @integration
  Scenario: Revoking a key clears its digest
    Given P1's digest is stored
    When P1's legacy key is revoked
    Then P1 holds no digest
    And looking up "sk-lw-p1" answers no project

  @integration
  Scenario: A new project stores no digest for its key that never authenticates
    When a project is created with a legacy key value that never authenticates
    Then it holds no digest

  @integration
  Scenario: A project created with a live legacy key stores its digest
    When a project is created with the live legacy key "sk-lw-p2"
    Then its digest is stored

  @unit
  Scenario: The backfill stores the digest of every live key once
    Given P1 and P2 hold live keys with no digest and P3 holds a revoked key
    When the background step "project:hash-legacy-api-keys" runs
    Then P1 and P2 hold their digests and P3 holds none
    And the report counts 2 keys hashed
    And running it again hashes nothing

  @unit
  Scenario: The backfill clears a digest an older release left behind
    Given P1's digest is stored
    And an older release revoked P1's key without touching the digest
    When the background step runs
    Then P1 holds no digest
    And the report counts 1 digest cleared

  @unit
  Scenario: The backfill dry run writes nothing
    Given P1 holds a live key with no digest
    When the background step runs as a dry run
    Then P1 still holds no digest
    And the report counts 1 key it would hash

  @unit
  Scenario: The backfill resumes after its checkpoint
    Given the step saved a checkpoint after P1
    When it runs again from that checkpoint
    Then it hashes only the projects after P1

  @unit
  Scenario: The backfill stops when it is aborted
    Given the step's signal is already aborted
    When the background step runs
    Then it hashes nothing and saves no checkpoint

  @unit
  Scenario: The backfill leaves the plaintext column as it was
    Given P1 holds a live key with no digest
    When the background step runs
    Then P1's legacy key column still holds "sk-lw-p1"
