Feature: A member backfills an online evaluation from its details page
  Beside Edit, a member picks a start date and sees how many stored traces will be judged and what
  that costs, sets the most it may spend, and starts it. A card on the page then shows how far it
  got, with a button that stops it, and why it ended. ADR-277
  (dev/docs/adr/277-online-evaluation-backfill.md). The job itself:
  modules/evaluation/specs/online-evaluation-backfill.feature.

  Background:
    Given a project with release_online_evaluations_editor on
    And an online evaluation with a query, opened on its details page

  @integration
  Scenario: A member sees the count and the cost before starting a backfill
    When a member opens Backfill
    Then the start date is 30 days ago
    And they read how many traces will be judged, how many already have a result and the cost
    And the most it may spend is filled in a little above the cost, and can be changed
    When they start it
    Then the backfill starts from that date, with that count and that amount
    And the card on the page says it is starting, with an empty bar

  @integration
  Scenario: A backfill of an evaluation that changed meanwhile is counted again
    Given a member opened Backfill, and the evaluation was edited since
    When they start it
    Then nothing starts, and it says the evaluation changed
    And the traces and the cost are counted again, to be confirmed as they are now

  @unit
  Scenario: A count from a sample does not read as exact
    When a preview counted from a sample
    Then a scaled count reads "About 30,000 traces"
    And a sample with few matches reads "Fewer than 200 of 120,000 traces"

  @integration
  Scenario: A member is told when most traces are judged again
    Given most of the matching traces have a good result from an earlier version
    When a member opens Backfill
    Then one line says they are judged again because the evaluation changed

  @integration
  Scenario: A judge with no known price needs an amount and says so
    Given the cost of the judge is not known
    When a member opens Backfill
    Then it says the cost is not known and that an unpriced judge cannot be stopped by its amount
    And it cannot be started without an amount

  @integration
  Scenario: An evaluation that pays no judge asks for no amount
    Given an evaluation that reads its result from the query
    When a member opens Backfill
    Then it reads free, and starts without an amount

  @integration
  Scenario: Nothing left to judge cannot be started
    Given every matching trace since the date has a result
    When a member opens Backfill
    Then it says none is left to judge, and it cannot be started

  @integration
  Scenario: A running backfill shows how far it got and can be stopped
    Given a running backfill
    When a member opens the page
    Then the card shows how many are judged, how far back it is and what it spent
    And another backfill cannot be started
    When they press Stop
    Then the backfill stops, and the card says so

  @unit
  Scenario: A backfill that ended says why
    Given backfills that ended done, stopped, at the amount, at a budget, by an edit and by errors
    And one whose evaluation was paused, and one whose project had online evaluations turned off
    When a member opens the page
    Then each card says why it ended, and the budget and the last error are named

  @integration
  Scenario: The card of an ended backfill goes after a week, also on a page left open
    Given a page left open on a backfill that ended
    When the backfill is read again more than a week after it ended
    Then its card is gone

  @unit
  Scenario: The results on the page follow a backfill
    Given a backfill that runs, one that ended two and a half minutes ago and one an hour ago
    When the page reads its results
    Then it reads them again every ten seconds for the first two, and not for the third
    And so a result whose judge call was still out when the backfill ended shows without a reload

  @integration
  Scenario: A backfill that cannot be read offers a retry
    Given the page cannot read the evaluation's backfill
    When a member opens the page
    Then it says the backfill could not be loaded, with a retry

  @integration
  Scenario: The latest results follow a backfill
    Given a running backfill
    When a member has the Results tab open
    Then the latest results are read again every ten seconds, as the chart is

  @integration
  Scenario: An evaluation that cannot be backfilled says why
    Given an evaluation that is paused
    When a member opens the page
    Then Backfill is off, and says to resume the evaluation first

  @integration
  Scenario: Backfill turns on once the evaluation is resumed
    Given a member opened the page of a paused evaluation
    When they resume it
    Then Backfill is on without a reload

  @integration
  Scenario: A member who may not start a backfill sees only its progress
    Given a member who can view evaluations but not manage them
    When they open the page while a backfill runs
    Then they see how far it got, without Backfill or Stop
