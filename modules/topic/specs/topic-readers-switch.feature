Feature: The readers of a moved project's topics read its topic clustering evaluation
  Once the move created a project's default topic evaluation (ADR-266), each live result of that
  evaluation lands in the topic read model every reader already uses: the topic in the project's
  Topic table and on the trace's TopicId. The topics page, the trace filters and list column,
  analytics, exports and LWQL read the evaluation's topics through it, and traces labelled before
  the switch keep their daily clustering topics. The daily clustering is gone (ADR-266 decision 11):
  a project gets new topics from a topic clustering evaluation or not at all. Nothing is dropped,
  so the previous release still reads every topic.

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
  Scenario: A project the move has not created an evaluation for keeps the topics it has
    Given the move held the project before creating an evaluation
    When a topic clustering evaluation reports a topic for a trace
    Then no trace is labelled

  # --- An evaluation a member adds ---

  @unit
  Scenario: A project without topics takes them from the topic clustering evaluation a member created
    Given a project without topics, which the move never held or created an evaluation for
    When an enabled topic clustering evaluation of the project reports a topic for a trace
    Then that evaluation becomes the one the project's topics come from
    And the topic is added to the project's topics and the trace is labelled with it

  @unit
  Scenario: A member's topic clustering evaluation takes over from a deleted or paused one
    Given a member deleted or paused the evaluation the project's topics came from
    When another enabled topic clustering evaluation of the project reports a topic
    Then the project's topics come from that evaluation from then on

  @unit
  Scenario: Another topic clustering evaluation changes nothing while the default one is enabled
    Given the evaluation the project's topics come from is enabled
    When another topic clustering evaluation of the project reports a topic
    Then no trace is labelled and the project's topics keep coming from the first one

  @unit
  Scenario: A project that waits for its move is left to the move
    Given a project with topics the move has not reached or holds
    When a topic clustering evaluation a member created reports a topic
    Then the project's topics do not come from that evaluation

  @unit
  Scenario: The clustering status names an evaluation a member just added
    Given a project whose topics come from no enabled evaluation, and which waits for no move
    When a member adds a topic clustering evaluation that has not reported yet
    Then the project's clustering status names that evaluation
    And it names none while the evaluation is paused, or while the project waits for its move

  # --- Nothing else writes topics ---

  @unit
  Scenario: A deleted or paused topic evaluation leaves the project without new topics
    Given a member deleted the project's topic clustering evaluation, or paused it
    Then the project's clustering status names no evaluation
    And no new topic is found until a topic clustering evaluation runs again

  # --- The topic settings page ---

  @integration
  Scenario: The topic settings show where a project's topics come from
    Given the project's clustering status names its topic clustering evaluation
    When a member opens the topic settings
    Then the page links to that evaluation

  @integration
  Scenario: The topic settings offer the topic clustering template when nothing finds topics
    Given the project's clustering status names no evaluation
    When a member opens the topic settings
    Then the page says new traces get no topics
    And one button opens a new online evaluation from the topic clustering template

  @integration
  Scenario: The topic settings promise no further daily run
    Given a project the daily clustering ran for
    When a member opens the topic settings
    Then the earlier daily runs are listed, and none of them promises a retry
    And a project the daily clustering never ran for shows no run history

  # --- Rollback ---

  @unit
  Scenario: The previous release reads the topics the evaluation added
    Given the evaluation added a topic to the project's topics
    Then it was recorded as a merge from clustering, which the previous release parses
