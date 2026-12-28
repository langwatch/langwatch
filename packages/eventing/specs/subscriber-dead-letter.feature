Feature: A subscriber whose order is not load-bearing dead-letters a spent job
  As the LangWatch eventing framework running subscribers on per-aggregate queue groups
  I want a subscriber to declare `onExhausted: "dead-letter"`, the option folds and maps declare
  So that one job that fails non-retryably, or runs out of retries, never holds back the rest of
  its group, and an operator can still redrive it from the dead-letter queue.

  Every subscriber kind takes the option: a projection subscriber (on a fold or a map), an event
  subscriber, a peer subscriber and a subscriber on a peer fold. A subscriber that declares nothing
  keeps blocking its group. Rulings: dev/docs/ARCHITECTURE.md section 9; the queue side is
  packages/group-queue/specs/dead-letter-on-exhaustion.feature.

  @unit
  Scenario: Each subscriber kind carries its declared outcome onto the jobs it queues
    Given a projection, an event, a peer and a peer-fold subscriber that each declare dead-letter
    And an event subscriber that declares nothing
    When each queues a job
    Then the queue reads dead-letter for the four that declared it
    And block for the one that did not

  @integration
  Scenario: A subscriber that dead-letters keeps its group flowing past a refused job
    Given a projection, an event and a peer subscriber that declare dead-letter
    And an event subscriber that declares nothing
    When the first of two events on one aggregate fails non-retryably in every subscriber
    Then each subscriber that declared dead-letter moves that job to the dead-letter queue
    And handles the second event
    And only the subscriber that declared nothing blocks its group

  @integration
  Scenario: A dead-lettered subscriber job is redriven by the operator
    Given a subscriber job that was dead-lettered
    And the cause of its failure is fixed
    When the operator redrives its group
    Then the job runs
    And the group leaves the dead-letter queue
