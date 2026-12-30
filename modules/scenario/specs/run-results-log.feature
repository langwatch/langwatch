Feature: A run's results read as a terminal log
  As a person reading a scenario run
  I want the results to read like a terminal log, with every line naming who wrote it
  So that I can scan what the run, the judge and any error said at a glance.

  Background: what the log is.
    The run view's results section shows the run's results as a log file. The log
    sits on the design system's terminal screen, which is the same dark screen in
    light and dark mode. Each entry starts with its role's tag (run, judge, error,
    warn) in a gutter, in that role's colour. Presentation only: the run's data and
    behaviour are unchanged.

  Rule: The log is a dark terminal screen in both colour modes

    @integration
    Scenario: The results log is a dark screen in a mono font
      Given a run that finished
      When its results log renders
      Then the log sits on the terminal screen colour
      And its text is set in the mono font

    @integration
    Scenario: The log's screen stays dark in light and dark mode
      Given the app is in light mode or in dark mode
      When the log's screen colour resolves
      Then it is the same near-black in both modes

  Rule: Every role reads by its tag as well as its colour

    @integration
    Scenario: The run's summary and the judge's criteria name their role
      Given a run the judge scored with one met and one unmet criterion
      When its results log renders
      Then the status line carries the "run" tag
      And the met and the unmet criteria each carry the "judge" tag
      And the judge's reasoning carries the "judge" tag

    @integration
    Scenario: An error and its hint name their role
      Given a run that failed with a handled error that has a hint
      When its results log renders
      Then the error line carries the "error" tag
      And the hint line carries the "warn" tag

    @integration
    Scenario: Every colour in the log meets WCAG AA on the log's screen
      Given each role tag colour and each status colour of the log
      When it is read against the log's screen in light and in dark mode
      Then it reads at 4.5:1 or more

  Rule: Turn separators are subtle but readable

    @integration
    Scenario: A turn separator's label meets WCAG AA on the run view
      Given a conversation turn with a separator
      When the separator renders in light and in dark mode
      Then its "Turn" label reads at 4.5:1 or more against the run view
