Feature: CI pulls Docker Hub images through a mirror
  As a developer waiting on CI
  I want public images to come from mirror.gcr.io
  So that Docker Hub's limit on anonymous pulls does not fail a job at random

  # Hosted runners share IP addresses, and Docker Hub counts anonymous pulls per address.
  # The workflows that build the images production runs take their bases from Docker Hub itself.

  @unit
  Scenario: A service container names the mirror's copy of its image
    Given a workflow job with a services: block
    Then no service image is a Docker Hub name, because services start before any step

  @unit
  Scenario: A job sends its Docker Hub pulls through the mirror before the first one
    Given a workflow job that runs docker pull, run or build, the package suites, or the ClickHouse start script
    Then an earlier step uses the docker-hub-mirror action or logs in to Docker Hub
    And a docker command that names a mirror.gcr.io image needs neither
    And neither does one that names our own image at latest, which the mirror can serve stale

  @unit
  Scenario: An image builder pulls through the mirror or logs in to Docker Hub
    Given a workflow job that sets up Docker Buildx
    Then the builder's own configuration names the mirror
    And a job that logs in to Docker Hub may leave it out
