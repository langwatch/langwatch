Feature: The package-suites weights are refreshed by a command
  As a developer waiting on the package-suites shards
  I want the weights that split them to be measured, not pasted by hand
  So that the run is not paced by a shard whose packages grew since the last paste

  # `.github/package-suites.weights` used to be refreshed by opening a green
  # main run's eight job summaries and pasting their blocks. Nobody did, and
  # the file drifted: trace-browser was listed at 595s and measured 213s, and
  # workflow-process was listed at 51s and measured 151s. `go run
  # ./cmd/suiteweights` reads the same numbers out of the job logs instead.
  #
  # The file is still committed and read from the checkout, never fetched by a
  # shard (specs/ci/shard-duration-weights.feature): every shard must compute
  # the same split. The command is how a person refreshes it, not something the
  # job runs.

  Rule: a weight is what a suite costs when it really runs

    @unit
    Scenario: A script's seconds are read from the job log
      Given a package-suites job log
      When it is read
      Then each package script it ran is measured in the seconds its group header names

    @unit
    Scenario: A suite Nx replayed from its cache does not make it look cheap
      Given a script Nx replayed from its cache in one run and ran for real in another
      When the weights are computed
      Then only the real run's seconds count

    @unit
    Scenario: A suite only ever replayed from the cache still has a weight
      Given a script Nx replayed from its cache in every run
      And the committed weights file does not name its package
      When the weights are computed
      Then its replayed seconds are its weight

    @unit
    Scenario: A package only ever replayed from the cache keeps its committed weight
      Given a package every sampled run replayed from the cache
      And the committed weights file names it
      When the weights are computed
      Then it keeps the committed weight rather than the replay's seconds

    # Main replays most unit suites from the cache, so a package whose browser
    # lane ran but whose unit lane only replayed read as a few seconds.
    @unit
    Scenario: A package partly replayed from the cache never weighs less than its committed weight
      Given a package one of whose scripts every sampled run, and every older run looked through, replayed from the cache
      And the committed weights file names it at more than the measured sum
      When the weights are computed
      Then it keeps the committed weight

    @unit
    Scenario: A script the newest runs only replayed is measured in an older run
      Given a script the newest green runs only replayed from the cache
      And an older green run that executed it
      When runs are collected
      Then that older run's seconds for the script count, and nothing else from that run
      And the package can weigh less than its committed weight

    @unit
    Scenario: A package's weight is the median of its runs, summed over its scripts
      Given a package whose unit and integration scripts were measured in three runs
      When the weights are computed
      Then its weight is the median of each script plus the median of the other

    # A split script's parts run on different shards; together they are what it costs.
    @unit
    Scenario: A split script's parts are measured as one script
      Given a run whose job logs hold every part of a split script
      When the weights are computed
      Then the parts' seconds are summed into one measurement of the script for that run

    @unit
    Scenario: Each part of a split script is measured on its own too
      Given runs whose job logs hold every part of a split script
      When the weights are computed
      Then each part's weight is the median of its own seconds
      And seconds measured under an older part count are left out

    # The api and worker suites start builds that Nx answers from its cache.
    @unit
    Scenario: A cache replay named in a part's output does not mark the part as replayed
      Given a part of a split script whose output holds the line Nx prints for a replay
      When the job log is read
      Then the part counts as run for real

  Rule: only complete, green runs are measured

    @unit
    Scenario: A run with a failed shard is skipped
      Given a main run where one package-suites shard failed
      When runs are collected
      Then that run is not measured and the next green one is

    @unit
    Scenario: Too few green runs is an error rather than a thin file
      Given fewer green main runs than were asked for
      When runs are collected
      Then the command fails without writing the file

    @unit
    Scenario: One named run can be measured, a pull request's too
      Given a pull request's run in which every shard passed
      When the command is given that run
      Then it is the only run measured

    @unit
    Scenario: Asking for no runs is an error rather than an empty file
      Given the command is asked to take the median over zero runs
      When runs are collected
      Then the command fails without writing the file

    @unit
    Scenario: GitHub's listings are read strictly
      Given gh lists runs and jobs one per line
      When a line is not the shape asked for
      Then the command fails rather than skipping it

  Rule: the file says where its numbers came from

    @unit
    Scenario: The file is written heaviest first and names its runs
      Given weights for several packages
      When the file is rendered
      Then the packages are listed heaviest first, ties by name
      And packages under the listing threshold are left to the default
      And the header names the runs the numbers came from

    @unit
    Scenario: A split script's weight has its own line
      Given a script the split register divides
      When the file is rendered
      Then the script's own seconds follow the packages as "<package>  <script>  <seconds>"

    @unit
    Scenario: Each part's weight has its own line
      Given a measured part of a split script
      When the file is rendered
      Then the part follows the scripts as "<package>  <script>  <part>/<parts>  <seconds>"

    @unit
    Scenario: A part that rounds to zero seconds gets no line
      Given a part of a split script whose seconds round to zero
      When the file is rendered
      Then that part has no line, since the split refuses a file with a zero in it
