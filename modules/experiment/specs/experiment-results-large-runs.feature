Feature: Experiment pages stay responsive on large runs and many experiments

  Runs with long outputs, runs with many rows and projects with many saved
  experiments stay light in the browser. The results page draws only the rows
  in view and a short preview of each cell, and the experiments list carries
  only what its table draws.

  @integration
  Scenario: The results page of a large run draws only the rows in view
    Given a finished run of 2,000 dataset rows scored by three evaluators
    When its results page opens inside the app shell
    Then the results table draws fewer than 100 rows
    And scrolling the table draws the rows that come into view

  @integration
  Scenario: A collapsed results cell draws only the start of a long output
    Given a target output and a dataset value of several pages each
    When the results table renders them collapsed
    Then each cell draws at most a short preview of its value
    And expanding the cell draws the first 10,000 characters, with a "(truncated)" indicator when there are more
    And copying the cell copies the full value

  @integration
  Scenario: A results table left alone does not render again
    Given a finished run of 50 rows over four targets, scrolled once
    When nothing else happens on its results page
    Then the results table does not render again

  @integration
  Scenario: A comparison of runs left alone does not render again
    Given two finished runs compared in the results table, scrolled once
    When nothing else happens on the page
    Then the results table does not render again

  @integration
  Scenario: Moving to another page from a results table completes
    Given a finished run whose results table was scrolled
    When the reader opens another page
    Then the other page is drawn

  @integration
  Scenario: A live run's new results leave the drawn cells in place
    Given a live run with one cell expanded
    When a new result arrives
    Then the drawn cells and headers are updated and not drawn anew
    And the expanded cell stays open

  @integration
  Scenario: An expanded cell stays on its row when an earlier row lands
    Given a live run that holds rows 0, 1 and 3, with row 3's answer expanded
    When row 2 lands
    Then the expanded cell still shows row 3's answer, in a single run, a comparison and its groups

  @integration
  Scenario: A live run's results are read again at most every three seconds
    Given an open run and the runs compared with it
    When a live run of the project keeps recording results
    Then each read of a run asks for a gap of three seconds between its refetches

  @integration
  Scenario: A live run's new results redraw the charts without animating them
    Given the charts of a live run
    When a new result arrives
    Then the bars are drawn at their new size at once

  @integration
  Scenario: A results cell draws its actions only once it is pointed at
    Given a target output with a cost, a latency and a trace
    When the results table renders it and nothing has pointed at it
    Then the cell draws no cost, latency, trace or copy action
    And pointing at the cell draws them
    And moving keyboard focus to the cell draws them too, and Enter expands it

  @unit
  Scenario: A collapsed preview stops at the line or character budget of its row height
    Given a value with many short lines or one long line
    When its collapsed preview is taken for a row height
    Then the preview stops at that row height's line budget or character budget, whichever comes first

  @unit
  Scenario: The experiments list carries only what its table draws
    Given an experiment whose saved workbench holds a large inline dataset
    And a workflow experiment whose saved workflow version holds a large DSL
    When the evaluations list is read
    Then each row carries its name, type, task, run summary and dates
    And no row carries the workbench's saved state or the workflow behind it

  @unit
  Scenario: The experiments list reads workflows only for the experiments on its page
    Given a project with 30 workflow experiments
    When the first page of 25 is listed
    Then the workflows of only those 25 experiments are read
