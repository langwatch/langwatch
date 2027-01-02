Feature: CI pulls Docker Hub images through a mirror
  As a developer waiting on CI
  I want public images to come from mirror.gcr.io
  So that Docker Hub's limit on anonymous pulls does not fail a job at random

  # Hosted runners share IP addresses, and Docker Hub counts anonymous pulls per address.
  # Left out of the check:
  #   publish-docker-ecr.yml and publish-docker-private.yml, which build the images production
  #   runs and take their bases from Docker Hub itself
  #   pulls inside a script or a Go command, except the ClickHouse start script and the package suites

  @unit
  Scenario: A service container names the mirror's copy of its image
    Given a workflow job with a services: block
    Then no service image is a Docker Hub name, because services start before any step

  @unit
  Scenario: A job container names the mirror's copy of its image
    Given a workflow job that runs inside a container, named in the job or through its matrix
    Then the container is no Docker Hub name, because it starts before any step

  @unit
  Scenario: A job sends its Docker Hub pulls through the mirror before the first one
    Given a workflow job that runs docker pull, run, build, create or compose, the package suites, or the ClickHouse start script
    Then an earlier step sets the mirror in the Docker daemon or logs in to Docker Hub
    And a docker command that names a mirror.gcr.io image needs neither
    And neither does one that names our own image at latest, which the mirror can serve stale

  @unit
  Scenario: An image builder pulls through the mirror or logs in to Docker Hub
    Given a workflow job that sets up Docker Buildx
    Then the builder's own configuration names the mirror
    And a job that logs in to Docker Hub may leave it out
