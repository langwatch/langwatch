Feature: A redelivered add-to-dataset action writes each row once

  The dataset action writes rows under fixed ids made of the trigger, the trace and the row's
  position. A settlement message delivered again (a page retried, or a write that landed
  without its claim) writes the same ids again, so the redelivery asks the dataset to keep the
  rows it already holds. A first delivery skips that look-up: it has written nothing yet.

  @unit
  Scenario: A redelivered persist asks the dataset to keep rows it already holds
    Given an add-to-dataset trigger and a persist message on its second delivery
    When the trace's rows are written
    Then the dataset write skips ids the dataset already holds

  @unit
  Scenario: A first delivery writes its rows without the look-up
    Given an add-to-dataset trigger and a persist message on its first delivery
    When the trace's rows are written
    Then the dataset write does not ask to skip existing ids

  @unit
  Scenario: A row id another dataset holds is not retried
    Given a redelivered dataset write whose row id another dataset holds
    When the dataset refuses it with code dataset_record_id_taken
    Then the dispatch fails as automation_dataset_unavailable and is not retried
