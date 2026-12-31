Feature: Isolated jsdom test files share a worker instead of starting a process each
  As a developer waiting on the jsdom suites
  I want an isolated test file to stop loading jsdom from scratch
  So that isolation costs a fresh window, not a fresh process

  # With a process per isolated file, every file loads jsdom's code again:
  # about 700ms of CPU, against about 6ms to build another window once it is
  # loaded. Vitest's vmForks pool keeps one worker per lane, loads jsdom once
  # in it, and gives each file a fresh module registry and window in its own
  # vm context. See ADR-184.

  Background:
    Given a suite whose config isolates some or all of its files through the shared vitest config

  @unit
  Scenario: Isolated files share a worker and get a fresh window each
    Given a jsdom suite
    When the suite's config is resolved
    Then the isolated files run on the vmForks pool, with a memory limit per worker
    And the files that share modules stay where they were
    And each project runs as a group of its own, so shuffled files do not restart its workers

  @unit
  Scenario: A file that cannot run in a vm context keeps a process of its own
    Given the suite's config asks for isolation in vm contexts
    And a test file the config names as needing its own process, or one that asks for the node environment
    When the suite's config is resolved
    Then that file runs isolated in a process of its own
    And no file runs in both places

  @unit
  Scenario: A file in a vm context finds the globals of a process of its own
    Given a test file that runs in a vm context
    When it reads a global that Node has and jsdom has not, such as ReadableStream
    Then it finds the worker's own
    And what it clones is made of its own context's objects

  @integration
  Scenario: Each file that shares modules gets its setup, whatever filled the module cache
    Given a suite with files in vm contexts and files that share modules
    And a module cache that only a file in a vm context has filled
    When two files that share modules run in one worker
    Then the setup files run for each of them

  @unit
  Scenario: A file that ends while it still loads something does not fail the run
    Given a test file in a vm context whose component is still loading a colour theme
    When the file's tests have all passed and its context is gone
    Then the import that is refused does not fail the run
    But any other error that no test catches still does

  @unit
  Scenario: A suite without a window, or one that asks for processes, keeps a process per isolated file
    Given a node suite whose config does not ask for vm contexts, or a jsdom suite whose config asks for processes
    When the suite's config is resolved
    Then its isolated files run on the forks pool, a process each

  @unit
  Scenario: Turning fast mode off keeps a process per isolated file
    Given the suite's config asks for isolation in vm contexts
    And fast mode is turned off for the run
    When the suite's config is resolved
    Then every isolated file runs on the forks pool, a process each
