Feature: The readers of a moved project's topics read its topic clustering evaluation
  Once the move created a project's default topic evaluation (ADR-266), each live result of that
  evaluation lands in the topic read model every reader already uses: the topic in the project's
  Topic table and on the trace's TopicId. The topics page, the trace filters and list column,
  analytics, exports and LWQL read the evaluation's topics through it, and traces labelled before
  the switch keep their daily clustering topics. The daily clustering writes nothing for such a
  project while its evaluation exists and is enabled. Nothing is dropped, so the previous release still reads every topic.

  Background:
    Given a project the move gave a topic clustering evaluation, marked created on its row

  # --- Results land on the topic read model ---

  @unit
  Scenario: A result of the default topic evaluation lands on its trace's topic
    When the evaluation reports the topic "Billing" for a trace
    Then trace is asked to label that trace with "Billing", near the time the result was reported

  @unit
  Scenario: A topic the daily clustering had keeps its id
    Given the daily clustering has the top-level topic "billing " under id "topic_old"
    When the evaluation reports the topic "Billing" for a trace
    Then the trace is labelled under "topic_old"
    And no topic is added to the project's topics

  @unit
  Scenario: A new topic is added to the project's topics under an id derived from its name
    Given the evaluation keeps the topic "Refunds", which the daily clustering never had
    When the evaluation reports "Refunds" for a trace
    Then the project's topic model merges "Refunds" as a top-level topic with the evaluation's centroid
    And the trace is labelled under that topic's id
    And every worker derives the same id for "Refunds" on this evaluation

  @unit
  Scenario: A topic the evaluation no longer keeps is never added without its centroid
    Given the evaluation does not keep the topic "Refunds"
    When the evaluation reports "Refunds" for a trace
    Then no topic is added to the project's topics
    And no trace is labelled

  @unit
  Scenario: A burst of results reads the project's move row and topics once
    When the evaluation reports topics for many traces within a minute
    Then the project's move row and topics are read once
    And they are read again once the minute has passed

  @unit
  Scenario: A new topic already in the project's topics is not added again
    Given the project's topics hold "Refunds" under its derived id
    When the evaluation reports "Refunds" for a trace
    Then no topic is added to the project's topics

  @unit
  Scenario: Results that name no topic leave the trace as it is
    Then no trace is labelled for a result that is "Other", errored, skipped or a backfill result
    And none for a result of another evaluation, or of another evaluator type

  @unit
  Scenario: A project the move has not created an evaluation for keeps its readers on the daily clustering
    Given the project's move row has no created evaluation
    When a topic clustering evaluation reports a topic for a trace
    Then no trace is labelled

  # --- The daily clustering stops writing ---

  @unit
  Scenario: The daily clustering runs no page for a project whose topics come from its evaluation
    When the daily clustering's run intent fires for the project
    Then no page runs and no run is recorded

  @unit
  Scenario: The daily clustering keeps running for a project not moved yet
    Given the project's move row has no created evaluation
    When the daily clustering's run intent fires for the project
    Then the page runs as before

  @unit
  Scenario: The daily clustering resumes when a member deletes or pauses the project's topic evaluation
    Given a member deleted the project's topic clustering evaluation, or disabled it
    Then the project's topics no longer come from its evaluation
    And the daily clustering's run intent runs the page as before

  @unit
  Scenario: The daily clustering resumes for a moved project whose organization turns the editor flag off
    Given the project's topic clustering evaluation still exists and is enabled
    When its organization has release_online_evaluations_editor off, so no evaluation window runs
    Then the project's topics no longer come from its evaluation until the flag is on again

  @unit
  Scenario: An unreadable editor flag leaves a moved project on its topic evaluation
    When whether release_online_evaluations_editor is on cannot be read
    Then the project's topics still come from its evaluation

  @unit
  Scenario: Run topic clustering points a moved project to its evaluation instead of starting a run
    When a member asks for a topic clustering run on the project
    Then no clustering run is requested
    And the answer names the topic clustering evaluation the project's topics come from

  @unit
  Scenario: The topic settings show where a moved project's topics come from
    Given the project's clustering status names its topic clustering evaluation
    Then the settings page links to that evaluation instead of offering a manual run
    And it shows no next scheduled run of the daily clustering
    And no run in its history promises a retry at the next scheduled run

  @unit
  Scenario: A manual clustering run skips a project whose topics come from its evaluation
    When an operator runs the clustering task for the project
    Then no page runs

  # --- Rollback ---

  @unit
  Scenario: The previous release reads the topics the evaluation added
    Given the evaluation added a topic to the project's topics
    Then it was recorded as a merge from clustering, which the previous release parses
