Feature: Webhook delivers gateway's spend and governance facts from its own side
  Gateway records spend steps and governance facts on its own pipelines and knows nothing of
  webhook. Webhook subscribes to those events as a peer (ARCHITECTURE §5, §9) and queues each
  one for delivery under its event id, at least once and idempotent per event id. The spend
  replay reads only webhook's endpoints, emitted log and stream, so webhook answers it, at
  main's path, body, answer, permission and plan gate.

  @unit
  Scenario: Each committed gateway spend step is queued for delivery under its own event id
    Given webhook's peer subscribers on gateway's spend events
    When a confirmed spend event reaches its subscriber
    Then delivery is requested once, named by the event's id
    And the request carries the spend step's type and data unchanged

  @unit
  Scenario: A recorded governance fact is queued for delivery under its own event id
    Given webhook's peer subscribers on gateway's governance events
    When a budget crossing reaches its subscriber
    Then delivery is requested once, named by the event's id
    And the request carries the crossing's type and data unchanged

  @unit
  Scenario: A redelivered gateway spend event is delivered once
    Given a memory-tier worker with one active HTTP endpoint
    When a request's admitted and confirmed spend events each reach webhook's subscribers twice
    Then the delivery log records one attempt for the endpoint
    And webhook_delivery holds one requested event per gateway event

  @unit
  Scenario: A gateway fact appended twice under one idempotency key is delivered once
    Given a memory-tier worker with one active HTTP endpoint
    When each spend fact reaches webhook's subscribers twice, under distinct event ids and one idempotency key
    Then the delivery log records one attempt for the endpoint
    And webhook_delivery holds one requested event per fact, keyed by its idempotency key

  @unit
  Scenario: The spend replay answers at main's path behind main's permission and plan gate
    Given webhook's replay route mounted with its plan gate
    When an organization whose plan lacks billing events posts a replay
    Then it is refused with 403 naming the enterprise feature
    And a request with no credential is refused with 401

  @unit
  Scenario: A spend outcome for an organization with no listening endpoint is not queued
    Given an organization with no ACTIVE endpoint subscribed to completed gateway requests
    When a confirmed spend outcome naming that organization reaches webhook
    Then no spend delivery is requested
    And the plan is not read

  @unit
  Scenario: A spend outcome is queued when an endpoint of its organization listens to it
    Given an organization with an ACTIVE endpoint subscribed to completed gateway requests
    And its plan has webhook endpoints enabled
    When a confirmed spend outcome naming that organization reaches webhook
    Then one spend delivery is requested with the outcome unchanged

  @unit
  Scenario: A spend outcome is not queued when the organization's plan has no webhooks
    Given an organization with an ACTIVE endpoint subscribed to completed gateway requests
    And its plan has webhook endpoints disabled
    When a confirmed spend outcome naming that organization reaches webhook
    Then no spend delivery is requested

  @unit
  Scenario: A disabled endpoint does not count as listening
    Given an organization whose only endpoint subscribed to completed gateway requests is disabled
    When a confirmed spend outcome naming that organization reaches webhook
    Then no spend delivery is requested

  @unit
  Scenario: A settled outcome is skipped when the organization listens only to completed requests
    Given an organization whose only ACTIVE endpoint subscribes to completed gateway requests
    When a settled spend outcome naming that organization reaches webhook
    Then no spend delivery is requested

  @unit
  Scenario: A spend outcome that names no organization is always queued
    Given an organization with no ACTIVE endpoint
    When a spend outcome that names no organization reaches webhook
    Then one spend delivery is requested

  @unit
  Scenario: An admission its outcomes depend on is always queued
    Given an organization with no ACTIVE endpoint
    When an admission whose outcomes do not carry attribution reaches webhook
    Then one spend delivery is requested
    And the delivery process keeps its attribution for outcomes that name no organization

  @unit
  Scenario: An admission whose outcomes carry attribution is skipped when nothing listens
    Given an organization with no ACTIVE endpoint subscribed to gateway requests
    When an admission whose outcomes carry attribution reaches webhook
    Then no spend delivery is requested
    And the delivery process, given that admission with nothing stashed, keeps no state and emits no delivery

  @unit
  Scenario: An outcome that names its organization is never stashed
    Given a delivery process that has not seen the request's admission
    When it folds an outcome that names its organization
    Then it emits the delivery at once and keeps no stashed outcome for an admission to release

  @unit
  Scenario: A failed endpoint read fails the request so the subscriber retries
    Given the endpoint read for the organization fails
    When a confirmed spend outcome naming that organization reaches webhook
    Then the request throws and no spend delivery is requested
