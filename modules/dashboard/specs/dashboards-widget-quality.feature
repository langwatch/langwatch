Feature: Dashboards widget quality: template widgets read the completeness report
  As a project member reading a board made from a template
  I want every number to say when it rests on part of the data, and every card to read in
  three seconds
  So that I never take missing data for a real zero, and never read a statistics lesson
  # Owner decisions: langwatch/tasks#911 "Owner asks and decisions log", section Missing data
  # and widget quality. Design source: the prototype's pass 8 (WIDGET_STANDARD.md) and its
  # pass 9 audit. The frame itself shows no traffic and missing fields: see
  # modules/analytics/specs/dashboard-widget-frame-states.feature.

  # ---------------------------------------------------------------------------
  # Sums, averages and prices
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Widget quality: a sum that misses prices reads as a lower bound
    Given a cost widget whose query reads each trace's cost
    When its completeness report finds traces with no price
    Then the total reads with a "+", such as "$830+"
    And an average or a rate never gets a "+"

  @unit
  Scenario: Widget quality: an average cost divides by the traces with a price
    Given a cost per request without an error, per call or per resolved conversation
    Then it divides by the share of traces whose price is known
    And a model with no price never pulls the average down

  @unit
  Scenario: Widget quality: a model with no price shows its own row with a dash
    Given a cost list by model or by source
    When the completeness report names a model with no price
    Then the model has its own "price unknown" row with a dash for its cost, never "$0.00"

  @unit
  Scenario: Widget quality: a source with no runs reads Nothing ran, never $0.00
    Given the "Production vs testing" widget
    When a source such as Experiments sent no traces in the period
    Then its row reads "Nothing ran"

  # ---------------------------------------------------------------------------
  # Time series
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Widget quality: a chart draws every bucket, a count as 0 and a measure as a gap
    Given a time-series widget and its query's report of every bucket in the window
    Then a bucket with no rows reads 0 for a count
    And it is a gap for a rate, an average or a percentile, with a faint dashed line across it
    And its hover says "No data"

  @unit
  Scenario: Widget quality: a headline never reads an empty bucket
    Given a widget whose big number is the latest or the first value of a series
    Then it reads the latest or the first bucket that has a value

  @unit
  Scenario: Widget quality: a change over the period compares whole days only
    Given a card that shows how far a total or a conversation's length moved, such as tokens over time
    When the window cuts its first or its last day short, as it does today until the reader's midnight
    Then the change compares the first full day with data with the last full day with data
    And its label says so: "last full day against the first"
    And conversation length shows that last full day's value beside the change, never today's
    And today is left out until it is over, even at 23:30
    And minute, hourly and weekly charts follow the same rule for their minutes, hours and weeks

  @unit
  Scenario: Widget quality: a day short by up to an hour still counts as whole
    Given a daily or weekly chart
    When its period ended at 23:59
    Then its last day counts as whole in a change over the period
    And a day of 23 hours, when the clocks go forward, counts from 01:00 the next day
    And an hourly chart gives its hours no such slack

  @unit
  Scenario: Widget quality: rows are judged by the period they were read for
    Given a card whose last minute, hour, day or week was not over when its rows were read
    When that one ends while the card still draws those rows, during a refresh or after a failed one
    Then it still counts as unfinished, so the card's change and its problem flag stay the same
    And once new rows arrive it counts as whole

  @unit
  Scenario: Widget quality: a day that is not over is never a quiet one
    Given a card that flags a day far from the usual one, such as requests or spend over time
    When today has 8 requests at 00:05 and the usual full day has 1,000
    Then the card raises no flag for today
    And a full day under a third of the usual requests still raises one
    And the usual is the median of the full days only, so with none the card raises no flag

  @unit
  Scenario: Widget quality: a rate reads its latest day without waiting for it to end
    Given a card on a rate or a percentile, such as the error rate, and a day that is not over
    Then its figure and its problem flag read that day

  @unit
  Scenario: Widget quality: a problem flag needs two whole days to compare
    Given a card whose problem flag compares the end of the period with its start
    When the period holds fewer than two whole days with data
    Then the card raises no flag

  @unit
  Scenario: Widget quality: with fewer than two whole days a card shows no change
    Given a period that holds fewer than two whole days with data
    Then the card shows its figure and no change over the period
    And tokens over time shows the tokens used in the period
    And conversation length and the error rate show their latest day

  @unit
  Scenario: Widget quality: a pass rate with nothing judged is a gap, never 0%
    Given a customer, topic or tool with nothing judged or called in the period
    Then its pass rate or error rate reads as a dash

  # ---------------------------------------------------------------------------
  # The card face
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Widget quality: rigour stays off the card face
    Then no figure, column or line is labelled "p95", "kappa" or "pts"
    And the widget's description says what a response time or an agreement score measures

  @unit
  Scenario: Widget quality: no generated sentence on a card face
    Given the "ship-verdict", "so-verdict", "ck-attention" and "Production vs testing" widgets
    Then the card shows figures and plain labels
    And a sentence that explains a figure is its hover or its description

  # ---------------------------------------------------------------------------
  # What a widget needs
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Widget quality: a widget lists only the needs no query can see
    Then a catalogue widget's needs name only a judge, a setting or a source to connect
    And a trace field such as cost or a conversation id is left to the query's report

  @unit
  Scenario: Widget quality: a widget over trace fields shows the frame's setup view, not its own
    Given a widget whose query reads only trace fields, such as topics or conversations
    Then the widget has no setup face of its own and stores no presence query
    And when the field is on no trace, the frame's setup view names it
