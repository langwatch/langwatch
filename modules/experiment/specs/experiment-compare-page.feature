Feature: The experiments list compares several experiments side by side
  As a person choosing between experiments
  I want one column per experiment's latest finished run
  So that I see which one is better without opening each, and when nothing can be said

  # Today's endpoints only: the runs call the list already makes for each row (read from the same
  # cache), and the workbench setup for a workbench row that names no dataset. At most one of each
  # per picked experiment. No run items are loaded: the run summary carries no error count, so
  # errors are not compared. A run's cells stand for its items; what a scorer decided (passed or
  # failed, errors and skips left out) comes from the summary's decided count, and that count is
  # what the minimum and the noise test use.

  @integration
  Scenario: Ticking experiments offers a comparison
    Given an experiments list of three experiments
    When I tick two of them
    Then a bar says "2 selected" and offers "Compare"
    And ticking none leaves no bar

  @integration
  Scenario: The bar stays clear of the Ask Langy launcher
    Given the Ask Langy launcher floats at the bottom-right corner
    When I tick two experiments
    Then the bar rests above the launcher, so "Compare" and "Clear" are never covered

  @unit
  Scenario: Picking is capped at five experiments
    Given five ticked experiments
    When I try to tick a sixth
    Then the pick is refused and the five stay
    And the other rows' boxes are disabled with the reason

  @integration
  Scenario: A pick survives a search or another page
    Given I ticked an experiment and then searched for another name
    When I compare
    Then the ticked experiment is still a column

  @integration
  Scenario: A comparison has a column per experiment and rows for what decides
    Given two experiments whose latest finished runs share the "correct" scorer
    When I open the comparison
    Then each column names its experiment and run
    And the rows read the primary scorer, other scores, cost, latency, items and dataset

  @unit
  Scenario: A column uses the latest finished run
    Given an experiment whose newest run was stopped and an earlier run finished
    When its column is read
    Then it shows the finished run and says a newer run did not finish

  @unit
  Scenario: A column holds back runs older than the list describes
    Given runs that are behind what the list reports
    When the column is read
    Then it is loading and shows no number

  @unit
  Scenario: An experiment with no finished run says so
    Given an experiment that has only a running run
    When its column is read
    Then the column reads "No finished run" and takes no part in a verdict

  @unit
  Scenario: A clear gap on the same data names the best one
    Given two experiments on the same dataset with 200 items each and pass rates of 90% and 70%
    When the verdict is read
    Then the 90% experiment is best

  @unit
  Scenario: A gap inside the noise names nobody
    Given two experiments on the same dataset with 200 items each and pass rates of 80% and 79%
    When the verdict is read
    Then it reads no clear winner

  @unit
  Scenario: Several experiments within the noise of the top share the lead
    Given three experiments on one dataset with 200 items and pass rates of 90%, 89% and 60%
    When the verdict is read
    Then the first two are best together

  @unit
  Scenario: Fewer than ten items cannot name a best one
    Given two experiments on the same dataset with 8 items each and pass rates of 100% and 0%
    When the verdict is read
    Then nothing is called best and the reason says there are too few items

  @unit
  Scenario: Different datasets cannot be compared
    Given two experiments on different datasets
    When the verdict is read
    Then nothing is called best and the reason names both datasets

  @unit
  Scenario: A dataset nobody recorded cannot be confirmed as the same
    Given an SDK experiment that recorded no dataset beside a workbench experiment
    When the verdict is read
    Then nothing is called best and the reason says the dataset is not recorded

  @unit
  Scenario: Different item counts cannot be compared
    Given two experiments on the same dataset that ran 100 and 120 items
    When the verdict is read
    Then nothing is called best and the reason names both counts

  @unit
  Scenario: A pooled run is never ranked
    Given an experiment whose run has two targets beside a one-target experiment
    When the verdict is read
    Then nothing is called best and the reason says the number is pooled

  @unit
  Scenario: A run that did not complete every cell is never ranked
    Given a finished run that completed 90 of 100 cells
    When the verdict is read
    Then nothing is called best

  @unit
  Scenario: Scorers some experiments lack are listed, not compared
    Given two experiments where only one reports a "faithfulness" scorer
    When the rows are read
    Then "faithfulness" is listed with a dash for the other and carries no verdict

  @unit
  Scenario: Experiments with no scorer in common have no primary row
    Given two experiments that report different scorers
    When the rows are read
    Then there is no primary scorer and no verdict

  @unit
  Scenario: A score that is not a pass rate is never ranked
    Given two experiments that share only an average score
    When the rows are read
    Then the row has no verdict

  @unit
  Scenario: A scorer named like an object property is an ordinary scorer
    Given a scorer named "constructor"
    When the column is read
    Then it is read as any other scorer

  @integration
  Scenario: The comparison reads the runs once per experiment
    Given three ticked experiments
    When I open the comparison
    Then each experiment's runs are read once, and no run items are read

  @integration
  Scenario: A workbench experiment with no listed dataset reads its setup
    Given a ticked workbench experiment whose list row names no dataset
    When I open the comparison
    Then its setup is read once and its dataset is shown

  @integration
  Scenario: A failed read is shown as failed, never as empty
    Given the runs of one ticked experiment fail to load
    When I open the comparison
    Then that column says it could not be loaded and the others still show

  @integration
  Scenario: The comparison can be left and reopened from the keyboard
    Given an open comparison
    When I activate "Back to experiments"
    Then the list returns, my pick is kept and focus is on "Compare"

  @unit
  Scenario: Items that errored are not scored items
    Given two experiments that ran 10 items each, of which only 2 were scored
    When the verdict is read
    Then nothing is called best and the reason says how many were scored

  @unit
  Scenario: A scorer with no decided count is never ranked
    Given an experiment whose summary carries no decided count for the scorer
    When the verdict is read
    Then nothing is called best and the reason says the count is not there

  @unit
  Scenario: The noise test runs over the scored items
    Given two experiments that ran 200 items each, of which 20 were scored, at 90% and 68%
    When the verdict is read
    Then it reads no clear winner

  @integration
  Scenario: A column says when fewer items were scored than run
    Given an experiment that ran 200 items and scored 180
    When I open the comparison
    Then its heading says "180 of 200 items scored", from its own scorers

  @unit
  Scenario: A run with several targets or repeats carries no scored note
    Given an experiment whose finished run has two targets and scored fewer cells than ran
    When I open the comparison
    Then its heading has no "items scored" note, since a cell is not an item there

  @integration
  Scenario: Picks belong to their project
    Given experiments ticked in one project and an open comparison
    When the project changes while the page stays
    Then the comparison closes, nothing of the first project is read in the second, and the picks return with the first project

  @integration
  Scenario: A deleted experiment leaves the picks
    Given three ticked experiments, some of them ticked on another page
    When one of them is deleted
    Then the bar counts two and the comparison has no column for it

  @unit
  Scenario: A stopped run is never the finished one
    Given an experiment whose newest run carries both a stop and a finish time and an earlier run finished
    When its column is read
    Then it shows the earlier run

  @integration
  Scenario: A pick made before the first run shows its run
    Given an experiment ticked while the list said it had no runs, which has run since
    When I open the comparison
    Then its column shows the run, from the list's latest copy of the experiment

  @integration
  Scenario: A pick the list shows with no runs is not read
    Given an experiment the list, as loaded now, shows with no runs, beside one with runs
    When I open the comparison
    Then the runs of the first are not read and its column says it has no runs

  @integration
  Scenario: A failed re-read is never ranked from the cached runs
    Given an experiment whose runs read fails while the list's cached copy is held
    When I open the comparison
    Then its column says the runs could not be loaded with Retry and nobody is ranked from the cached copy

  @integration
  Scenario: A pick the list no longer shows is still read
    Given an experiment ticked while the list showed no runs, which another page now holds
    When I open the comparison
    Then its runs are read and its column shows them

  @unit
  Scenario: Without a scorer in common the notice still says why
    Given experiments with no scorer in common, one of which scored nothing and one with no recorded dataset
    When the notice is read
    Then it names the experiment that scored nothing and every other blocking reason

  @integration
  Scenario: A failed setup read is a failure, not an unrecorded dataset
    Given a workbench experiment whose setup cannot be read
    When I open the comparison
    Then its column says it could not load its setup and offers Retry, and the dataset is not called unrecorded

  @integration
  Scenario: A failed read can be retried in its column
    Given an experiment whose runs cannot be read
    When I press Retry in its column
    Then its numbers appear

  @unit
  Scenario: Two scorers with one name are never merged
    Given a run whose two scorers share a name, beside an experiment with one scorer of that name
    When the rows are read
    Then both are listed with their ids and none is ranked

  @integration
  Scenario: No Best badge while a column is loading
    Given three experiments of which one is still loading
    When I open the comparison
    Then the numbers of the other two show and nobody is marked Best

  @integration
  Scenario: No Best badge from runs the list cached
    Given an experiment whose runs are the list's cached copy while they are read again
    When I open the comparison
    Then its column is loading and nobody is marked Best

  @integration
  Scenario: A run in which nothing was scored shows no latency
    Given an experiment whose finished run scored nothing, beside one that scored
    When I open the comparison
    Then its heading says "Nothing was scored", its latency is a dash with that reason and its cost stays

  @unit
  Scenario: Every reason that applies is named
    Given experiments with a dataset not recorded for one and different datasets for others
    When the verdict is read
    Then each reason is its own short line

  @integration
  Scenario: When every runs read fails the notice says so
    Given two ticked experiments whose runs both fail to load
    When I open the comparison
    Then the notice says the runs of both could not be loaded, not that nothing can be compared

  @integration
  Scenario: Cells of a column not read yet say why they are empty
    Given one ticked experiment whose runs fail to load and one still loading
    When I open the comparison
    Then a screen reader hears "Failed to load" and "Loading" in their cells, never "Not recorded"

  @integration
  Scenario: The comparison's reads run through the real query layer
    Given three ticked experiments, one whose runs fail to load
    When the columns are read over the real transport
    Then the reads run at once, the failed column is failed, the others are ready, and Retry reads it again
