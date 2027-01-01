Feature: An online evaluation's judge is checked once a day
  As a team that relies on a judge
  I want its results compared with what my users say and with a stronger model
  So that I see when it stops being right without reviewing results by hand

  Behind release_online_evaluations_editor (ADR-283). Once a UTC day each enabled online evaluation
  that runs on arriving traces is checked, and the Review tab shows what the checks found. The
  thumbs check calls no model and runs for everyone. A stronger model judges results again only
  where a member switched that on.

  # --- The clock ---

  @unit
  Scenario: Each evaluation is checked once a UTC day
    Given two online evaluations, one checked today already
    When the hourly clock ticks
    Then one check is sent, for the other one
    And an evaluation of a project without the editor flag gets none

  @unit
  Scenario: The day's checks are spread over its first hours
    Given many online evaluations and a UTC day that just began
    When the clock ticks each hour
    Then each tick sends a part of them, and by the sixth hour all were sent

  @unit
  Scenario: The daily checks leave slots for new traces
    Given a project whose evaluations are all being checked
    When a trace of the project arrives
    Then the checks hold only the project's share of slots for slow work
    And the other scheduled runs of evaluations are not limited

  @unit
  Scenario: Old checks are deleted
    Given a check and results judged again more than 90 days ago
    When the clock ticks
    Then they are deleted, and newer ones stay

  @integration
  Scenario: The daily clock lists every enabled evaluation of arriving traces
    Given enabled, disabled and guardrail online evaluations in several projects
    When the clock pages through them by id
    Then each enabled one that runs on arriving traces is listed once

  # --- Thumbs down ---

  @unit
  Scenario: Thumbs down are compared with the judge's answers
    Given three traces with a thumbs down in the last 30 days
    And the evaluation failed two of them and passed the third
    When the day's check runs
    Then it keeps 2 of 3 for that day

  @unit
  Scenario: Only a pass or a fail of the running version counts
    Given thumbs down on a trace judged by an older version, one with a score only, and one not judged
    When the day's check runs
    Then none of them is counted

  @unit
  Scenario: Thumbs that cannot be read leave the day unchecked
    Given a project whose thumbs cannot be read now
    When the day's check runs
    Then no check is kept for that day, so the next hour's clock sends it again

  # --- A stronger model ---

  @unit
  Scenario: Judging again is off until a member switches it on
    Given an online evaluation whose judge gives a pass or a fail
    When the day's check runs
    Then no model is called

  @unit
  Scenario: A stronger model judges yesterday's results again
    Given judging again is on, and the project has a stronger default Judge model
    When the day's check runs
    Then up to 20 of yesterday's results of the running version are judged with that model
    And only the model changed: the prompt, the examples and the failing answers are the judge's own
    And the model is sent the query's system prompts where the judge was
    And each answer is kept as the same as the stored one or not

  @unit
  Scenario: A category is judged again by its label
    Given a judge that answers with a category
    When a stronger model judges its results again
    Then an answer is the same only when it names the stored category

  @unit
  Scenario: A result judged again changes nothing a customer reads
    Given a result judged again with another answer
    Then the answer is kept in a table of its own and evaluation_runs is not written
    And no event is recorded, so nothing is billed, alerted on or counted again

  @unit
  Scenario: Judging again counts toward the evaluation's own daily cap
    When a result is judged again
    Then its spend names the online evaluation, as a live result's does
    And the daily cap and the budgets are asked before each call

  @unit
  Scenario: Judging again stops at the daily cap or a spent budget
    Given an online evaluation whose daily cap is reached after two results
    When the day's check judges results again
    Then no third call is made, and the check says it stopped at a limit

  @unit
  Scenario: Switching judging again off stops a check that is running
    Given a check that judged one result again
    When a member switches judging again off
    Then no second call is made, and the answer it has is kept

  @unit
  Scenario: Judging again stops where the budgets cannot be read
    When the budgets cannot be read before a call
    Then no call is made

  @unit
  Scenario: Judging again gives up on a model that does not answer
    Given a stronger model whose calls fail
    When the day's check judges results again
    Then it stops after three failures in a row, and the thumbs are still checked

  @unit
  Scenario: The stronger model is the project's default Judge model, else its Default model
    Given a project's default models
    Then the first that costs more to read than the judge's own model is used
    And LangWatch's hosted judge and decision models are passed over
    And a judge on LangWatch Instant is compared by its listed price
    And a model without a known price is passed over

  @unit
  Scenario: A new listed price of LangWatch's judges does not start judging again
    Given an evaluation on LangWatch Evals, whose listed price falls
    When the project's default model costs less than 0.37 USD per 1M input tokens
    Then it does not count as stronger, whatever Evals is listed at
    And LangWatch Judge is compared at 0.24 USD per 1M in the same way

  @unit
  Scenario: Without a stronger model nothing is judged again
    Given judging again is on and the project's default models cost no more than the judge's
    When the day's check runs
    Then no model is called, and the check says there was no stronger model

  @unit
  Scenario: Only judges whose answers can be compared are judged again
    Given an evaluation that runs code, reads its query, scores, or judges whole conversations
    Then judging again is not offered on it

  @unit
  Scenario: The agreement covers the last seven days of the running version
    Given results judged again over ten days and by two versions
    When the checks are read
    Then the count holds the last seven days of the running version
    And an answer from before the evaluation got its evaluator is left out

  @unit
  Scenario: The cost of judging again shows before it is switched on
    Given a stronger model and recent results of about 1,000 tokens each
    When a member who may see costs reads the checks
    Then about what a day costs is given for 20 such results
    And a member who may not see costs gets none

  @unit
  Scenario: Judging again cannot be switched on without a stronger model
    Given a project with no stronger default model
    When a member switches it on
    Then it stays off
    And it stays off for a member who may not see what it costs
    And one that was on can always be switched off

  @unit
  Scenario: Judging again can be switched off whatever else cannot be read
    Given judging again is on
    When the project's models cannot be read, or the evaluation itself was switched off
    Then a member can still switch judging again off, and is told it is off

  # --- Erasure ---

  @unit
  Scenario: Deleting a trace forever deletes what was judged again on it
    Given results judged again on two traces
    When one trace is deleted forever
    Then its answers are gone from the checks, and the other's stay

  @unit
  Scenario: A trace deleted while it was judged again keeps no answer
    Given a trace deleted forever while the stronger model judges it
    When the model answers
    Then nothing is kept

  @unit
  Scenario: An answer is kept only on a trace known not to be deleted
    Given a stronger model that answered on a trace
    When it cannot be told whether the trace was deleted forever
    Then the answer is not kept, and the check stops after three in a row
    And an answer whose trace was deleted during the save is deleted again

  # --- Stored ---

  @integration
  Scenario: Checks and answers are kept once each in the database
    Given a check and an answer that are both written twice
    Then each is kept once
    And the switch is on once, for its own online evaluation
