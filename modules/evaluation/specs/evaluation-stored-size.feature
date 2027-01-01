Feature: Evaluation run sizes are stored on disk so the storage meter reads them exactly
  As the storage meter
  I sum each tenant's `_size_bytes` in evaluation_runs
  So that evaluation runs are billed at their real size, not dropped to zero

  `_size_bytes` came to evaluation_runs by ALTER (goose 00032). Parts written before that
  hold no stored value, so ClickHouse recomputes it on every read from Inputs and Details,
  and a large tenant's sum runs out of memory. The meter then counts the table as zero.

  In a Wide part, materialising the column writes only the new column file and hard-links the
  others, so backups that compare file checksums upload only that file. A Compact part keeps
  every column in one file, which is rewritten in full; a dry run reports those bytes. The step
  materialises one weekly partition at a time, so each mutation's work stays bounded.

  @integration
  Scenario: Evaluation run parts written before the size column store it after the upgrade
    Given evaluation_runs parts written before `_size_bytes` existed
    When the evaluation step that stores run sizes runs
    Then every active evaluation_runs part stores `_size_bytes` on disk
    And the tenant's `_size_bytes` sum is the same as before
    And the other column files of a materialised part are unchanged

  @unit
  Scenario: The step materialises one partition at a time and saves after each
    Given the shared target has two partitions and a private dataplane one, each with parts without stored sizes
    When the step runs
    Then it starts one materialisation per partition, waiting for each before the next
    And it saves its progress after each partition

  @unit
  Scenario: A target that already stores every size is left alone
    Given every evaluation_runs part on a target already stores `_size_bytes`
    When the step runs, or runs a second time
    Then it starts no materialisation on that target

  @unit
  Scenario: A dry run reports what it would rewrite and starts nothing
    Given a target with evaluation_runs partitions holding parts without stored sizes
    When the step runs as a dry run
    Then it reports, per target, the partitions, their parts and bytes on disk, and the Compact bytes rewritten in full
    And no materialisation is started

  @unit
  Scenario: A running materialisation is waited on, not started a second time
    Given a materialisation of evaluation run sizes is already running in a partition
    When the step runs
    Then it starts nothing in that partition and goes on once that materialisation is done

  @unit
  Scenario: A failed materialisation fails the step with ClickHouse's reason
    Given ClickHouse reports the materialisation of evaluation run sizes as failed
    When the step runs
    Then the step fails naming the target, the partition, the mutation and the reason

  @unit
  Scenario: A materialisation that ends with parts still unstored fails the step
    Given a materialisation of evaluation run sizes ends, for example killed, with parts still unstored
    When the step runs
    Then the step fails naming the target, the partition and how many parts are left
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

  @unit
  Scenario: An aborted run starts no further partition
    Given the step is materialising the first of several partitions
    When the run is aborted
    Then it saves the partition it finished and starts no other

  # ClickHouse runs a cancelled part again by itself, unless merges stay stopped on the table.
  @unit
  Scenario: A materialisation held up by a cancelled part is waited for and logged once
    Given ClickHouse lists a cancelled part as the reason a partition's materialisation has not finished
    When the step waits on it over several polls
    Then it logs one warning per target with ClickHouse's text, the partition, the mutation and the parts left
    And it goes on waiting until the materialisation is done
