# The topic-clustering event stream owns the topic model. The Topic table is
# its projection: rebuildable by replay, written only by the projection.
Feature: Topic clustering owns the topic model

  Topics and subtopics are facts recorded on the project's topic
  clustering stream. Every surface that shows or filters by topics reads
  the projected model; every change to the model is an event. Projects
  that already had topics before this change are seeded into the stream
  on a scheduled wake, so replay reproduces them.

  Background:
    Given a project with an event-sourced topic clustering process

  @unit
  Scenario: A batch clustering run replaces the topic model through the stream
    Given a batch clustering run an earlier release recorded with a new set of topics
    When the stream is replayed
    Then the projected topics replace the previous ones
    And the topic ids match the ids assigned to the project's traces

  @unit
  Scenario: An incremental clustering run extends the model
    Given an incremental clustering run an earlier release recorded with new subtopics
    When the stream is replayed
    Then the recorded event merges them into the model
    And existing topics keep their ids and names

  @unimplemented
  Scenario: Recording the same run's topics twice changes nothing
    Given a clustering run whose topics were already recorded
    When the same run's topics are recorded again
    Then the projected model is unchanged

  @unimplemented
  Scenario: Topic surfaces read the projected model
    When the user opens a surface that shows topics
    Then the topics come from the projected model
    And filtering by topic uses the same ids as before

  @unimplemented
  Scenario: Existing topics are seeded into the stream on a scheduled wake
    Given a project whose topics predate event-sourced ownership
    When the clustering pipeline's seed process wakes
    Then the project's existing topics are recorded as a seed event
    And their ids, names, and hierarchy are preserved exactly
    And re-running the seed changes nothing

  @unit
  Scenario: Existing topics are asked for once per scheduled wake
    When the clustering pipeline's seed process wakes
    Then the topic model seed is asked for once
    And no clustering run is asked for

  @unit
  Scenario: The seed is recorded at the time of the project's newest topic
    Given a project whose topics predate event-sourced ownership
    When its topics are recorded as a seed event
    Then the event carries the time of the newest of them

  @unit
  Scenario: Seeding reaches every project that predates ownership
    Given many projects whose topics predate event-sourced ownership
    When the clustering pipeline's seed process wakes
    Then every one of those projects is seeded, not just the first page
    And a project the projection already owns is left untouched

  @unit
  Scenario: A late duplicate seed can never remove recorded topics
    Given a project whose topics were seeded and then extended by clustering
    When a duplicate seed carrying only the original topics arrives late
    Then the model keeps every topic recorded since the first seed

  @unimplemented
  Scenario: Seeding coordinates across replicas without a deploy-time job
    Given several worker replicas able to run the seed
    When seeding runs on its scheduled wake
    Then replicas coordinate through a shared claim when it can be taken
    And without the claim the seed still runs safely because it is idempotent
    And no separate deploy-time job or chart hook is involved

  @unimplemented
  Scenario: The topic model is rebuildable from the event log
    Given the projected topic model is lost or corrupted
    When projections are replayed from the event log
    Then the same topics, hierarchy, and clustering state come back

  @unimplemented
  Scenario: The topic-model seed runs as an upgrade ledger step
    Given an installation upgraded from a release whose projects hold pre-ownership topics
    When the worker runs the background step "topic:seed-topic-model-history"
    Then every project without a projected topic model has its topics recorded on the stream
    And the step's checkpoint names the last project of each page it finished
    And running the step again records nothing new

  @unimplemented
  Scenario: A topic-model seed step that fails for a project resumes before that project
    Given one project's topics cannot be recorded
    When the step "topic:seed-topic-model-history" runs
    Then the step fails naming how many projects it could not seed
    And its checkpoint stops before the page that held the failed project
    And retrying the step reaches that project again

  @unimplemented
  Scenario: A dry run of the topic-model seed writes nothing
    When the step "topic:seed-topic-model-history" runs as a dry run
    Then it reports how many projects it would seed
    And it records no topics and saves no checkpoint

  @unit
  Scenario: A large topic model is stored without one long transaction
    Given a clustering run that recorded hundreds of topics, each with a centroid
    When the projection stores the model
    Then the topics are written in bounded chunks, parents before subtopics
    And no single database transaction spans the whole model
    And the projection cursor moves only after every topic is written

  @unit
  Scenario: A store that fails partway leaves the cursor for a replay
    Given the projection has stored an earlier model
    When storing the next model fails after some topics were written
    Then the projection cursor still names the earlier event
    And no stale topic has been deleted

  @integration
  Scenario: Replaying a store that failed partway converges to the new model
    Given storing a replace or a merge event failed after some topics were written
    When the worker replays the event, folding it over the stored model
    Then the stored topics are exactly the model a clean fold produces
    And the projection cursor names the replayed event

  @integration
  Scenario: A stored topic model reads back exactly as recorded
    When the projection stores a model of hundreds of topics
    Then every topic reads back with the same fields, centroid and recorded time

  @unit
  Scenario: A topic id recorded twice in one model is stored once
    When the projection stores a model that lists one topic id twice
    Then the topic is written once, with its last entry

  @integration
  Scenario: Recorded times are stored the same in any session time zone
    Given a database session in a time zone other than UTC
    When the projection stores a model
    Then each topic's recorded time reads back unshifted

  @unit
  Scenario: Stale subtopics are removed before their parents
    When the projection stores a model that drops some topics
    Then the dropped subtopics are deleted before the dropped parents
    And a model with no topics deletes nothing

  @unit
  Scenario: A topic id another project owns is refused before anything is written
    Given another project owns one of the model's topic ids
    When the projection stores the model
    Then the store fails before any topic is written or deleted
    And the projection cursor does not move

  @integration
  Scenario: A topic id from another project never overwrites that project's topic
    Given another project holds a topic with a given id
    When this project's model carries a topic with the same id
    Then the store fails before any of this project's topics is written
    And the projection cursor does not move
    And the other project's topic is unchanged
