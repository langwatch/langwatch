# See dev/docs/adr/051-event-sourced-topic-clustering.md for the
# architectural rationale (process-manager scheduling, ADR-049 substrate).
Feature: Event-sourced topic clustering scheduling

  Topic clustering runs are scheduled and orchestrated by a per-project
  process manager instead of BullMQ jobs and an external cron. The
  process owns a durable daily wake-up, the run lifecycle, and the
  pagination cursor; the clustering effect itself (mode selection,
  cadence gate, work detection, langevals calls) is unchanged. Every
  run outcome is recorded as an event and reflected in durable state
  the settings page can show.

  Background:
    Given a project with traces eligible for topic clustering
    And the project's clustering process exists with a scheduled daily wake

  Scenario: Daily wake runs clustering and reschedules itself
    When the project's wake comes due
    Then a single clustering run intent is dispatched for today's slot
    And the clustering effect runs with the same gates as before
    And the run outcome is recorded on the project's durable state
    And the next wake is scheduled at the project's next daily slot

  @unit
  Scenario: A project whose organization nobody stands in clusters nothing
    Given the only member of the project's organization is suspended
    When a clustering page is dispatched, the first of a run or a continuation
    Then no page runs
    And the run ends as skipped for a suspended organization, with its window left open
    And a run asked once the suspension is lifted starts at once

  @unit
  Scenario: A skipped run that cannot be recorded is retried
    Given the only member of the project's organization is suspended
    And ending the run as skipped cannot be recorded
    When a clustering page is dispatched
    Then the dispatch fails, so the outbox retries it and the run does not stay open

  @unit
  Scenario: A clustering page waits when the organization's standing cannot be read
    Given the standing of the project's organization cannot be read
    When a clustering page is dispatched
    Then no page runs and the outbox retries it

  @unit
  Scenario: A clustering run fails when the standing stays unreadable to the last attempt
    Given the standing of the project's organization cannot be read on any attempt
    When the last attempt of a clustering page is dispatched
    Then no page runs and the run is recorded as failed, which frees its slot

  @unit
  Scenario: A run suspended between pages reads as skipped and keeps what it found
    Given a clustering walk that sorted traces on its first page
    When the organization is suspended before the second page
    Then the run reads as skipped for a suspended organization in its history and its status
    And the history keeps the traces and topics the first page found

  @integration
  Scenario: The daily clustering resumes once the organization stands again
    Given a daily run was passed over while nobody in the organization stood
    When somebody stands again and the next daily wake comes due
    Then the clustering runs from the schedule the project already had

  Scenario: Each project keeps a stable daily slot spread across the fleet
    Given two projects with clustering processes
    Then their daily slots differ according to their project identity
    And a project's slot stays the same from one day to the next

  Scenario: Manual trigger runs immediately and surfaces a gate skip
    When the user triggers clustering from the settings page
    Then a clustering run intent is dispatched without waiting for the daily slot
    And the daily schedule is not disturbed
    And if the cadence gate declines the run, the skip reason is recorded and visible

  Scenario: A run in progress is visible while it is still working
    Given a clustering run has started and has not finished
    When the user opens the topic clustering settings page
    Then they see that a run is in progress
    And this holds for a scheduled run as much as a manual one
    And it holds for a run that finishes in a single page

  Scenario: Asking for a run while one is already working says so
    Given a clustering run is already in progress
    When the user asks to run clustering from the settings page
    Then they are told a run is already in progress
    And they are not told a new run has started

  Scenario: A large backlog is processed page by page through durable cursors
    Given a clustering run that fills a whole page of traces
    When the run completes with a continuation cursor
    Then a continuation intent for the next page is dispatched
    And pages continue until a run completes without a cursor

  Scenario: A crash mid-backlog resumes from the last committed page
    Given a clustering run committed its first page and continuation cursor
    When the worker process restarts
    Then the pending continuation intent is recovered from durable storage
    And clustering resumes from the committed cursor, not from the beginning

  @unit
  Scenario: A failing clustering effect retries then records a visible failure
    Given the clustering effect fails persistently for a reason of ours
    When the intent has been attempted 3 times
    Then no further attempts are made for that intent
    And the failure is recorded on the project's durable state
    And the settings page can show the failed outcome

  # Retrying a misconfiguration cannot fix it. Three attempts against a project
  # with no model configured produce three identical failures, three records at
  # error level, and the same outcome the first attempt already knew — while
  # the customer waits longer to be told what to change.
  @unit
  Scenario: A failure only the customer can fix is recorded without burning retries
    Given clustering failed because no default model is configured
    When the first attempt fails
    Then the failure is recorded immediately with its own code
    And no further attempts are made for that intent
    And the record is logged below error level
    And it is counted apart from the failures that page us

  # langevals names a model-provider refusal with a stable code in its error
  # detail. That code is evidence; prose quoting a provider error is not.
  @unit
  Scenario: A model provider refusal named by the clustering service is the customer's to fix
    Given the clustering service refused a page because the model provider rejected the credentials
    When the page fails
    Then the failure carries the provider-authentication code
    And it is marked as something the customer can resolve

  @unit
  Scenario: A model provider with no API key named by the clustering service is the customer's to fix
    Given the clustering service refused a page because the model provider has no API key
    When the page fails
    Then the failure carries the provider-key-missing code, not the provider-authentication code
    And it is marked as something the customer can resolve

  @unit
  Scenario: A model endpoint the outbound policy refuses, named by the clustering service, is the customer's to fix
    Given the clustering service refused a page because the outbound policy refused the model endpoint
    When the page fails
    Then the failure carries the provider-endpoint-refused code
    And it is marked as something the customer can resolve

  @unit
  Scenario: A model the provider no longer offers, named by the clustering service, is the customer's to fix
    Given the clustering service refused a page because the provider shut the model down or the key has no access to it
    When the page fails
    Then the failure carries the model-unavailable code, not the clustering-service code
    And it is marked as something the customer can resolve

  @integration
  Scenario: The topic settings say when the model is not offered to the key
    Given clustering failed because the provider does not offer the model
    When the user opens the topic clustering settings page
    Then the last run and the run history say so and point at the default models

  @unit
  Scenario: A model provider rate limit named by the clustering service is the customer's to fix
    Given the clustering service refused a page because the model provider rate limited the key
    When the page fails
    Then the failure carries the provider-quota code
    And it is marked as something the customer can resolve

  @unit
  Scenario: A clustering service failure without a provider code stays ours
    Given the clustering service refused a page with no provider code, or with a request the provider called malformed
    When the page fails
    Then the failure carries the clustering-service code
    And it is not marked as something the customer can resolve

  Scenario: A failure the user can fix shows guidance, not a stack trace
    Given clustering failed because no default model is configured
    When the user opens the topic clustering settings page
    Then they see guidance pointing at the model provider settings
    And the failure is marked as something they can resolve

  Scenario: Internal failures never expose raw error detail to the user
    Given clustering failed inside the clustering service
    When the user opens the topic clustering settings page
    Then they see that the run failed on our side and will retry
    And the raw error text is not returned to the product surface
    And the full error remains recorded for operators

  Scenario: Duplicate event delivery cannot double-run a slot
    Given a committed clustering event is delivered twice
    Then the process consumes it once
    And no duplicate run intent is inserted for the same slot

  Scenario: A stale wake stands down
    Given a wake was scheduled and the process has since advanced
    When the stale wake fires
    Then it causes no state change and no intent

  Scenario: A project's first trace bootstraps its clustering schedule
    Given a project that has never received a trace
    When its first trace arrives
    Then a clustering process is created for the project
    And its first daily wake is scheduled
    And re-sending the bootstrap request changes nothing

  @unit
  Scenario: trace's first-trace milestone bootstraps the project's clustering schedule from topic's side
    Given the topic_clustering_processing pipeline
    When trace records a project's first trace as its own milestone
    Then topic's peer subscriber requests the project's clustering bootstrap
    And trace holds no topic peer to ask it

  @unit
  Scenario: trace's later-trace milestone re-asserts the project's clustering schedule
    Given the topic_clustering_processing pipeline
    When trace records a later trace on a project
    Then topic's peer subscriber requests the project's clustering bootstrap
    And a project that lost its schedule gets it back on its next trace

  @unit
  Scenario: a redelivered trace milestone requests the clustering bootstrap once
    Given the topic_clustering_processing pipeline
    When the same milestone is delivered twice, or both milestones arrive in one claim window
    Then the bootstrap request is sent once
    And the second delivery does not fail

  @unit
  Scenario: Existing projects are backfilled on a scheduled wake
    Given eligible projects that predate process-managed scheduling
    When the clustering pipeline's hourly seed process wakes, once across the fleet
    Then each project gets a clustering process with a scheduled wake
    And re-running the seed on a later wake changes nothing
    And this is a scheduled process on the clustering pipeline, never a deploy-time job

  @unit
  Scenario: The schedule seed coordinates across replicas without a deploy-time job
    Given several worker replicas able to run the seed
    When the schedule seed runs on its scheduled wake
    Then replicas coordinate through a shared claim when it can be taken
    And without the claim the seed still runs safely because it is idempotent
    And a fresh install with no eligible projects marks itself done
    And a project that failed to schedule is retried on the next wake

  @unit
  Scenario: A project's clustering bootstrap is rate-limited to once per hour
    Given a project whose traces keep arriving
    When its clustering bootstrap is asked for on every trace
    Then the bootstrap request is sent once per project per hour
    And a different project is claimed independently

  @unit
  Scenario: A project's clustering bootstrap fails open when the claim cannot be taken
    Given the shared claim store cannot answer
    When a project's clustering bootstrap is asked for
    Then the bootstrap request is sent anyway rather than leaving the project unscheduled

  Scenario: The settings page shows the schedule state
    When the user opens the topic clustering settings page
    Then they see the last run's time, mode, and outcome
    And they see when the next run is scheduled

  Scenario: Run status is rebuildable from the event log
    Given the run status read model is lost or corrupted
    When projections are replayed from the event log
    Then the settings page shows the same last-run facts as before

  Scenario: Clustering no longer depends on the retired scheduling path
    Then clustering runs on its durable per-project schedule with no external scheduler to configure
    And there is no separate clustering scheduler left for an operator to run or monitor
    And traces keep being assigned to topics exactly as before
