Feature: Slow jobs hold only part of a tenant's slots
  As someone whose project runs slow evaluations
  I want my new traces to be processed while an evaluation backlog drains
  So that a trace shows up when it is sent, however long the evaluations take

  A tenant's in-flight cap (specs/tenant-soft-cap.feature) counts every group alike, so slow jobs
  could hold all of it. A command that declares `limitedSlots` puts its groups under a share:
  together they hold at most 80% of the cap. They still count in the tenant's total. Groups over
  the share wait in a parked set of their own. The jobs an evaluation leaves behind declare
  `limitedSlots: "first"`: they count in the same share and go before new evaluations. ADR-094 has
  the reasons.

  Background:
    Given a queue whose evaluation groups are limited

  Rule: Limited groups leave part of the cap to the rest

    @integration
    Scenario: A trace sent behind a full evaluation backlog is dispatched at once
      Given a project with a cap of 50 and 200 evaluations waiting
      And the project's evaluations hold all the slots they may
      When a trace of the same project is staged
      Then the next dispatch claims the trace
      And 40 evaluations are running

    @integration
    Scenario: The other groups may use the whole cap
      Given a project with a cap of 50 and no evaluation
      When 60 traces are staged
      Then 50 of them are dispatched

    @integration
    Scenario: Running evaluations count toward the project's cap
      Given a project with a cap of 50 whose evaluations hold their 40 slots
      When 20 traces are staged
      Then 10 of them are dispatched
      And 50 groups of the project are running

    @integration
    Scenario: A freed slot goes to the oldest waiting group that may take it
      Given a project at its cap with older evaluations and newer traces waiting
      When one of its traces completes
      Then the oldest waiting trace is dispatched
      When one of its evaluations completes
      Then the oldest waiting evaluation is dispatched

    @integration
    Scenario: The share follows the live fair-dispatch level
      Given a cap of 5, a global budget of 20 and one busy project
      When its evaluations are dispatched
      Then they hold 16 slots, 80% of the level
      And idle slots never take them past 80% of the budget

    @integration
    Scenario: Idle slots go to evaluations past their share of a low level
      Given two busy projects sharing a global budget and a worker with idle slots
      When a project's evaluations are at their share
      Then the idle slots run more of its evaluations
      And a trace of that project still finds its part of the level free

  Rule: What an evaluation leaves behind counts in the share and goes first

    @integration
    Scenario: New traces find slots while evaluations and their follow-up jobs wait
      Given a project with a cap of 50 and 300 evaluations waiting
      And every evaluation that ends leaves four follow-up jobs
      When traces of the project keep arriving until the backlog is done
      Then each trace is claimed by the next dispatch
      And evaluations and follow-up jobs never hold more than 40 slots together
      And no more follow-up jobs wait than two rounds of 40 evaluations leave

    @integration
    Scenario: A freed slot goes to a follow-up job before an older evaluation
      Given a project whose evaluations hold their share with older evaluations waiting
      And a follow-up job waiting
      When one of the evaluations completes
      Then the follow-up job is dispatched, at the time it was due
      And the oldest waiting evaluation takes the next slot

    @integration
    Scenario: No new evaluation starts while a follow-up job has no slot
      Given a follow-up job waiting over the share
      When the share has room again and a new evaluation is staged
      Then the evaluation waits until the follow-up job has its slot

    @integration
    Scenario: A second job keeps a waiting follow-up group ahead of the evaluations
      Given a follow-up group and evaluations waiting over the share
      When a second job is staged into the follow-up group
      Then the group is still the next to be dispatched

    @integration
    Scenario: The periodic check keeps a follow-up job ahead of the evaluations
      Given a project whose evaluations hold their share
      And older evaluations and a follow-up job waiting
      When a slot gets free and the periodic check runs before the next claim
      Then the follow-up job is dispatched, and an older evaluation only when there is room for it

    @integration
    Scenario: A follow-up job that waits a second time keeps its due time
      Given a follow-up job that left the parked set for a free slot
      When another claim takes that slot first
      Then the follow-up job waits again, ahead of the evaluations
      And the time it was due has not changed

    @integration
    Scenario: An earlier job staged into a restored follow-up group moves its due time
      Given a follow-up job that left the parked set for a free slot
      When a job that is due earlier is staged into its group before the claim
      Then the group is dispatched first, at the earlier due time

    @integration
    Scenario: Turning the cap off gives a follow-up job its due time back
      Given older evaluations and a follow-up job waiting over the share, or restored for a free slot
      When the workers restart with a cap of 0
      Then all of them are dispatched in the order they were due

  Rule: Existing cap settings keep their meaning

    @integration
    Scenario: A cap of zero applies no share
      Given a cap of 0
      When 20 evaluations are staged
      Then all of them are dispatched
      And nothing is parked

    @integration
    Scenario: A cap of one is not split
      Given a cap of 1
      When an evaluation and then a trace are staged
      Then the evaluation is dispatched first and the trace waits for it

  Rule: Every way a claim ends frees both counts

    @integration
    Scenario Outline: An evaluation's slot is free after it ends
      Given a project whose evaluations are at their share with more waiting
      When one of them <ends>
      Then a waiting evaluation is dispatched in its place

      Examples:
        | ends                       |
        | completes                  |
        | waits out a retry          |
        | is blocked                 |
        | loses its worker           |

    @integration
    Scenario: A long evaluation keeps its slot while its heartbeat runs
      Given a running evaluation past its first expiry
      When its heartbeat renewed it
      Then it still counts toward the share

    @integration
    Scenario: A follow-up job that waits in its place lends its slot out once
      Given one slot for limited groups, held by a follow-up job that keeps its place
      And another job of its group and two other follow-up groups behind it
      When the first job waits on work that is still running
      Then one of the other groups takes the slot, and the second one still waits
      And after the wait the first job takes a free slot again, ahead of its group's other job
      And no count is left once every job has run

    @integration
    Scenario: A follow-up job that waits in its place outlives its worker
      Given a follow-up job that keeps its place and waits
      When its worker dies during the wait
      Then another worker runs another follow-up job meanwhile, then the first job after the wait
      And no count is left once every job has run

    @integration
    Scenario: A follow-up job that waited in its place outlives the worker that runs it again
      Given a follow-up job that keeps its place, has waited, and runs again
      When the worker that runs it dies
      Then another worker runs it once the dead claim ran out, ahead of its group's other job
      And no count is left once every job has run

  Rule: No waiting evaluation is lost or overlooked

    @integration
    Scenario: Every evaluation of a backlog runs once
      Given 120 evaluations and 30 traces of one project
      When they are dispatched and completed until nothing is left
      Then each ran exactly once
      And no parked set, count or parked mark is left

    @integration
    Scenario: Another job for a waiting evaluation joins it where it waits
      Given an evaluation group waiting over the share
      When a second job is staged into it
      Then the group is still parked and holds both jobs

    @integration
    Scenario: A paused project's evaluations stay parked until it resumes
      Given a paused project with evaluations waiting over the share
      When dispatch runs, and runs again after the pause is removed
      Then nothing is dispatched during the pause
      And the evaluations are dispatched after it

    @integration
    Scenario: The backlog bound counts waiting evaluations
      Given a backlog bound of 5 and 5 evaluations waiting over the share
      When a send would open one more group for the project
      Then it is refused

    @integration
    Scenario: Turning the cap off drains the waiting evaluations
      Given evaluations waiting over the share
      When the workers restart with a cap of 0
      Then every waiting evaluation is dispatched

    @integration
    Scenario: The stranded-group reaper keeps waiting evaluations
      Given an evaluation that has waited over the share longer than the reaper's age
      When the reaper runs
      Then the evaluation keeps its jobs

    @integration
    Scenario: A worker of the previous release dispatches the waiting evaluations
      Given evaluations a current worker parked over the share
      When only workers of the previous release dispatch
      Then every evaluation runs exactly once

    @integration
    Scenario: An evaluation the previous release put back in line keeps its other jobs
      Given a waiting evaluation that a worker of the previous release staged a second job into
      When a current worker claims and completes its first job
      Then the group waits over the share again
      And its keys have no expiry and carry the parked mark

    @unit
    Scenario: The parked gauge and log name the project once
      Given a project with waiting traces and waiting evaluations
      When the queue's metrics are collected
      Then the parked gauge counts both
      And the log names the project, not its parked sets

  Rule: Operators see one project

    @integration
    Scenario: The Queues page counts a project's waiting evaluations with the rest
      Given a project with waiting traces and waiting evaluations
      When an operator opens the parked projects, the project's groups and its counts
      Then the project is listed once with both kinds
      And its longest wait is that of the oldest job, not of the follow-up job that goes first
      And its groups are paged in the order they leave, oldest first within each kind
      And a follow-up job shows the time it was due

    @integration
    Scenario: The Queues page shows when a follow-up job that goes first was due
      Given a follow-up job that left the parked set and is not claimed yet
      When an operator opens the queue
      Then the job shows the time it was due

  Rule: A pipeline says which commands are limited

    @unit
    Scenario: The evaluation pipeline limits the groups that run evaluations
      Given the evaluation pipeline is registered
      When the queue asks which groups are limited
      Then the group of an evaluation run is one of them
      And the groups of its folds and its other readers are limited too, and go first
      And the groups of trace processing are not

    @unit
    Scenario: The trace pipeline limits what it records of an evaluation
      Given the trace pipeline is registered
      When the queue asks which groups are limited
      Then the groups that record an evaluation's outcome are limited, and go first
      And the groups that record spans are not

    @unit
    Scenario Outline: The jobs an evaluation's result starts in another pipeline are limited
      Given the <pipeline> pipeline is registered
      When its lanes for an evaluation's result are read
      Then they are limited, and go first

      Examples:
        | pipeline   |
        | automation |
        | topic      |
        | digest     |
        | nurturing  |

    @integration
    Scenario: The groups a pipeline limits are limited on the queue
      Given a queue built from an eventing definition that names limited groups
      When more of them are sent than their share of the cap
      Then only the share runs at once
