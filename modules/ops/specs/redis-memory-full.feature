Feature: A Redis at its memory ceiling is reported, not left to stall the pipeline
  As someone running LangWatch on my own cluster,
  I want an error when Redis reaches its memory ceiling,
  so that a stalled pipeline does not go unnoticed.

  The chart starts Redis with noeviction. Past maxmemory it refuses every write
  with "OOM command not allowed", so no job can be sent, tenants park and the
  workers sit idle. Before this, nothing logged above warn level.

  @unit
  Scenario: Redis memory is graded against its ceiling
    Given Redis reports used memory and its maxmemory
    When the ops metrics writer samples it
    Then under 80% of the ceiling is ok, from 80% near, and from 95% full
    And a Redis with no ceiling is unbounded

  @unit
  Scenario: A full Redis is logged at error level on entering and while it lasts
    Given Redis was under its ceiling
    When a sample finds it full
    Then the writer logs an error naming how to make room
    And it logs again only after five minutes while Redis stays full

  @unit
  Scenario: A full Redis is reported by a pod whose lease write it refuses
    Given Redis is at its ceiling and refuses the write that claims the metrics lease
    When a pod runs its metrics cycle
    Then the pod logs the Redis-full error and sets the memory ratio gauge
    And it scans no queue
