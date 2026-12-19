Feature: CI builds the langwatch chart's dependencies from a subchart cache
  As a developer waiting on a pull request
  I want the chart's remote subcharts read from a cache rather than downloaded
  So that one bad answer from GitHub releases does not fail the run

  # The langwatch chart pins prometheus from the prometheus-community repository,
  # whose archives live on GitHub releases. On 2026-12-01 that download answered
  # "618 jwt:expired" and failed package-suites jobs. cmd/chartdeps builds the
  # dependencies with helm reading a loopback mirror of a local cache, and
  # .github/actions/helm-subchart-cache keeps that cache between runs.

  @unit
  Scenario: A cold cache downloads the subchart once, checks it and caches it
    Given the subchart cache does not hold the pinned prometheus archive
    When the chart dependencies are built
    Then the archive is resolved through the repository index
    And its sha256 must match the index digest before it is cached

  @unit
  Scenario: A warm cache builds the dependencies without the network
    Given the subchart cache holds the pinned archive and its recorded digest
    When the chart dependencies are built with the upstream repository down
    Then helm builds every dependency from the loopback mirror

  @unit
  Scenario: A failed download is retried a bounded number of times
    Given the archive download answers an error such as 618 jwt:expired
    When the chart dependencies are built
    Then the download is retried with backoff
    And the build fails naming the last error once the attempts run out, caching nothing

  @unit
  Scenario: A damaged or mismatched archive is never used
    Given the cached archive no longer matches its recorded digest, or a download differs from the index digest
    When the chart dependencies are built
    Then the archive is downloaded again or refused

  @unit
  Scenario: Every CI job that builds the chart dependencies restores the cache
    Given a workflow job builds the langwatch chart's dependencies
    Then it sets up Go and restores the subchart cache first
    And it does not run helm dependency build on the chart directly
    And the cache action pins actions/cache by SHA and keys on Chart.yaml
