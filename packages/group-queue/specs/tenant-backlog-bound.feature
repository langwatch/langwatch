Feature: One tenant's parked backlog on a queue is bounded at staging
  As the queue shared by every project's pipelines on one Redis
  I want a tenant that already holds many parked groups to stop opening new ones in Redis
  So that a bulk import in one project cannot fill shared Redis and delay other projects' work,
  and nothing it sends is lost.

  A tenant over its in-flight cap has its extra groups parked. A fresh send that would open a
  new group for a tenant whose parked groups reached the backlog bound is refused whole by the
  staging script: it writes nothing and answers TenantBacklogFullError, retryable and naming a
  wait of half a minute. A job for a group the tenant already has is still staged, so work in
  flight keeps its order. Restages, redrives and every other internal stage never ask for the
  bound. The caller keeps refused work in the Postgres hand-off outbox and stages it again later
  (ADR-093). The bound defaults to 20000 parked groups per tenant per queue; 0 turns it off.

  @integration
  Scenario: A send that would open a new group for a tenant at its backlog bound is refused
    Given a tenant whose parked groups reached the backlog bound
    When a fresh send stages a job for a group the tenant does not have yet
    Then the stage is refused
    And no key of that group is written and the pending counter is unchanged

  @integration
  Scenario: A tenant at its backlog bound still adds to the groups it already has
    Given a tenant whose parked groups reached the backlog bound
    When a fresh send stages a job for one of its parked groups
    Then the job is staged into that group

  @integration
  Scenario: Other tenants stage as before while one tenant is at its backlog bound
    Given one tenant at its backlog bound and another tenant below it
    When a fresh send opens a new group for the other tenant
    Then the job is staged
    And a tenant below its bound opens new groups as before, by one job or a batch

  @integration
  Scenario: A repeat its dedup key squashes is never refused
    Given a tenant whose parked groups reached the backlog bound
    And a job of a new group dispatched while its dedup key, kept past dispatch, is still alive
    When a fresh send repeats that job
    Then the repeat is squashed, not refused

  @integration
  Scenario: A group whose claim outlived its active key still takes jobs at the bound
    Given a tenant whose parked groups reached the backlog bound
    And a group whose only job sits in a claim record after its active key expired
    When a fresh send stages a job for that group
    Then the job is staged into that group

  @integration
  Scenario: A restage and a send that does not ask for the bound are never refused
    Given a tenant whose parked groups reached the backlog bound
    When a job is staged by a caller that does not ask for the bound, such as a retry restage
    Then the job is staged into a new group

  @integration
  Scenario: A batch holding a job that would open a new group for a tenant at its bound is refused whole
    Given a tenant at its backlog bound and a batch holding one of its new groups beside another tenant's job
    When the batch is staged as one send
    Then the whole batch is refused and none of its jobs is staged

  @integration
  Scenario: Work owed for data already held is never refused
    Given a tenant whose parked groups reached the backlog bound
    When an erasure's refold sends jobs that open new groups, marked exempt from the bound
    Then every job is staged, by send, sendBatch or sendEach

  @integration
  Scenario: A bound of zero turns the check off
    Given the backlog bound is 0
    When a fresh send opens a new group for a tenant with many parked groups
    Then the job is staged

  @integration
  Scenario: A refused send names a retryable wait so its caller hands it to a slower lane
    Given a queue whose backlog bound one tenant has reached
    When send, sendBatch and sendEach offer that tenant new groups
    Then send and sendBatch throw TenantBacklogFullError, retryable and naming a wait
    And sendEach answers that job rejected with the same error while staging the others

  @unit
  Scenario: A command sent as owed work is never refused
    Given a command that records something already owed, such as a charge
    When its caller marks the send exempt from the backlog bound
    Then send, sendBatch and sendEach stage it with that mark, so the bound never refuses it

  @unit
  Scenario: A command refused over its tenant's backlog bound is kept in the outbox until it stages
    Given a command send the queue refused because the tenant's backlog is full
    When the command sender handles the refusal
    Then the send succeeds and the command is recorded in the hand-off outbox
    And the row stays pending while the queue keeps refusing it, spending none of its delivery attempts
    And it is staged once when the queue accepts it again

  @unit
  Scenario: The backlog bound is an operator setting, on by default
    Given LANGWATCH_DISPATCH_TENANT_BACKLOG_BOUND
    When the stores config reads it
    Then the queue policy carries the bound it names, and 0 turns the bound off
    And with the setting absent the queue keeps its default of 20000
