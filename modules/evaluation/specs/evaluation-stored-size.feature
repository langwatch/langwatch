Feature: Evaluation run sizes are stored on disk so the storage meter reads them exactly
  As the storage meter
  I sum each tenant's `_size_bytes` in evaluation_runs
  So that evaluation runs are billed at their real size, not dropped to zero

  `_size_bytes` came to evaluation_runs by ALTER (goose 00032). Parts written before that
  hold no stored value, so ClickHouse recomputes it on every read from Inputs and Details,
  and a large tenant's sum runs out of memory. The meter then counts the table as zero.

  @integration
  Scenario: Evaluation run parts written before the size column store it after the upgrade
    Given evaluation_runs parts written before `_size_bytes` existed
    When the evaluation step that stores run sizes runs
    Then every active evaluation_runs part stores `_size_bytes` on disk
    And the tenant's `_size_bytes` sum is the same as before

  @unit
  Scenario: The step starts one materialisation per ClickHouse target and waits for it
    Given the shared target and a private dataplane each have evaluation_runs parts without stored sizes
    When the step runs
    Then it starts one materialisation on each target and saves its progress after each

  @unit
  Scenario: A target that already stores every size is left alone
    Given every evaluation_runs part on a target already stores `_size_bytes`
    When the step runs, or runs a second time
    Then it starts no materialisation on that target

  @unit
  Scenario: A dry run lists the targets it would materialise and starts nothing
    Given a target with evaluation_runs parts without stored sizes
    When the step runs as a dry run
    Then it reports the target under wouldStart
    And no materialisation is started

  @unit
  Scenario: A running materialisation is waited on, not started a second time
    Given a materialisation of evaluation run sizes is already running on a target
    When the step runs
    Then it starts nothing and finishes once that materialisation is done

  @unit
  Scenario: A failed materialisation fails the step with ClickHouse's reason
    Given ClickHouse reports the materialisation of evaluation run sizes as failed
    When the step runs
    Then the step fails naming the target, the mutation and the reason

  @unit
  Scenario: A materialisation that ends with parts still unstored fails the step
    Given a materialisation of evaluation run sizes ends, for example killed, with parts still unstored
    When the step runs
    Then the step fails naming the target and how many parts are left
    And that target is not saved as done

  @unit
  Scenario: One failing target does not stop the others
    Given the materialisation fails on a private dataplane but not on the shared target
    When the step runs
    Then the shared target is stored and saved as done
    And the step fails naming the private dataplane

  @unit
  Scenario: Every target is checked again on each run
    Given a target saved as done by an earlier run now has parts without stored sizes
    When the step runs again
    Then it starts a materialisation on that target
