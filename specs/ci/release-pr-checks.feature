Feature: A release pull request runs only the checks a version bump can fail
  release-please rewrites up to eight release pull requests every 4 hours. Each
  changes a version, a changelog and a manifest, yet ran the type checks, the
  type-aware lint, the generated clients and three application suites.

  # The `checks` job keeps what reads versions: the workspace invariants, the architecture
  # policies over the release manifest and uv.lock, and the CI script tests. Formatting, the docs
  # checks, the chart tests and release-manifest-check are workflows of their own and still run.
  @unit
  Scenario: A release pull request skips the jobs no version can fail
    Given a pull request release-please opened
    When langwatch-app-ci.yml decides which jobs to start
    Then only the static checks run, without the generated files and the steps that need them
    And the checks main requires are still reported

  # A released version is one the release manifest moves in the same pull request.
  @unit
  Scenario: Released versions, changelogs and the upgrade manifest make a release
    Given a pull request that moves a version in the release manifest
    When every other changed line only moves that version, or is in a changelog or the upgrade manifest of that version
    Then the pull request changes nothing but a release

  @unit
  Scenario Outline: A release pull request that changes anything else runs every job
    Given a release pull request
    When it also <changes>
    Then it is not taken for a release, and the path is named in the log

    Examples:
      | changes                                     |
      | edits a line of code                        |
      | adds a line beside the version it moves     |
      | adds, deletes or replaces a file            |
      | moves a version the manifest does not move  |
      | makes a file executable or a link           |

  @unit
  Scenario: A release check that gives no answer runs every job
    Given a pull request from a release-please branch
    When its changes cannot be read, or it changes nothing
    Then every job runs as on any other pull request

  @unit
  Scenario: Only the release bot's own pull request skips them
    Given a pull request from a release-please branch
    When another account opened it, or it carries the ci:full label
    Then every job runs as on any other pull request

  @unit
  Scenario: Main and the merge queue run every job on a release
    Given a merged release pull request, or one in the merge queue
    When langwatch-app-ci.yml decides which jobs to start
    Then no job is skipped for being a release
