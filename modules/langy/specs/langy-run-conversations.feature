Feature: Which conversations a module started
  A module that starts Langy conversations for a person can ask which ones a project holds, so it can
  tell the traces of its own work from everybody else's.

  @unit
  Scenario: Run conversations since an instant include the archived ones
    Given a project with run and interactive conversations, one run archived and one started earlier
    When the run conversations since an instant are read
    Then every run conversation created since then is answered, newest first
    And interactive conversations and another project's are not
