Feature: An npx install makes no outbound calls beyond license sync and usage report by default
  As an operator running `npx @langwatch/server`
  I want the same outbound defaults the Docker images and the Helm chart carry
  So that the install does not call third parties unless I opt in

  @unit
  Scenario: The app and the workers turn off Prisma's version check
    When the launcher starts the app or the workers
    Then the process env carries "CHECKPOINT_DISABLE=1"

  @unit
  Scenario: Prisma's version check stays off whatever the user's .env says
    Given the user's .env sets CHECKPOINT_DISABLE to "0"
    When the launcher starts the app or the workers
    Then the process env carries "CHECKPOINT_DISABLE=1"

  @unit
  Scenario: The app and the workers read tokenizer files from disk
    When the launcher starts the app or the workers
    Then the process env points TIKTOKENS_PATH at the launcher's tokenizer cache

  @unit
  Scenario: nlpgo reads the model catalog the app ships with
    When the launcher starts nlpgo
    Then the process env points LANGWATCH_MODEL_CATALOG_DIR at the app's model catalog

  @unit
  Scenario: A value in the user's .env overrides a default
    Given the user's .env sets TIKTOKENS_PATH or LANGWATCH_MODEL_CATALOG_DIR
    When the launcher starts the service
    Then the process env carries the user's value

  @unit
  Scenario: The tokenizer files are downloaded once at install time
    Given the tokenizer cache holds every file tiktoken's registry names
    When the install step runs
    Then nothing is downloaded

  @unit
  Scenario: A missing tokenizer file is downloaded at install time
    Given the tokenizer cache misses a file tiktoken's registry names
    When the install step runs
    Then the app's download script fills the cache
