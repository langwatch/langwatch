Feature: Topic clustering in the online evaluation editor and on its Results tab
  Behind release_online_evaluations_editor, a batch-level online evaluation can group its items
  into topics each window (evaluator type langwatch/topic_clustering, ADR-262). The editor offers
  Topic clustering as a way to judge only at batch level; it picks no model, since it uses the
  project's topic clustering models from Settings. The Results tab of such an evaluation lists
  its topics with their share of the conversations and, joined with another evaluation's
  verdicts on the same conversations, the share that was resolved.

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  # --- The editor ---

  @integration
  Scenario: Topic clustering is offered at batch level
    Given the evaluation runs at batch level
    When the member looks at How to judge
    Then Topic clustering can be picked
    And picking it says it groups the conversations of each window into topics and labels each with its topic
    And no model is asked for

  @integration
  Scenario: Topic clustering is not offered at trace or conversation level
    Given the evaluation runs on each trace
    When the member looks at How to judge
    Then Topic clustering is dimmed and cannot be picked
    And hovering its tile says Topic clustering runs only at batch level

  @integration
  Scenario: Saving a topic clustering evaluation writes the topic clustering evaluator
    Given the evaluation runs at batch level with Topic clustering picked
    When the member saves it
    Then the evaluator is saved with the type langwatch/topic_clustering and no model
    And the online evaluation is saved at batch level with its schedule

  @integration
  Scenario: Leaving batch level with Topic clustering picked stops the save
    Given Topic clustering was picked at batch level
    When the member moves the evaluation to trace level and saves
    Then nothing is saved
    And How to judge says Topic clustering runs only at batch level

  @integration
  Scenario: A saved topic clustering evaluation opens with Topic clustering picked
    Given a saved batch-level evaluation whose evaluator is langwatch/topic_clustering
    When the editor opens it
    Then Topic clustering is picked and How to judge can be edited

  @integration
  Scenario: A topic clustering evaluation the move created shows its time and saves it unchanged
    Given a topic clustering evaluation the move created to run at 37 14 * * * in UTC
    When the member opens it
    Then its schedule reads Daily at 14:37, with an hour to change
    And saving without changing the schedule sends 37 14 * * * in UTC

  @unit
  Scenario: Test it runs a topic clustering draft
    Given Topic clustering is picked
    Then Test it can run, and groups the traces of the latest window into topics

  @integration
  Scenario: The topic clustering template opens ready to save
    Given a page without topics links to the topic clustering template
    When the member opens it and saves
    Then an online evaluation named Topics is saved at batch level on a daily schedule
    And it groups the inputs of the project's traces into topics

  # --- The Results tab ---

  @integration
  Scenario: The Results tab of a topic clustering evaluation lists its topics
    Given a topic clustering evaluation with topics in the period
    When the member opens its Results tab
    Then a Topics card lists each topic with a share bar and its share of the conversations
    And Other is the last row
    And the share of labels card is not shown, since the Topics card lists the same labels
    And no daily Judged chart sits above the Topics card

  @integration
  Scenario: The Results tab of a topic clustering evaluation counts each conversation once
    Given a topic clustering evaluation whose overlapping windows judged 10 conversations 30 times
    When the member opens its Results tab
    Then the header names its kind as "Topic clustering"
    And the headline reads "Topics" with how many topics it found, and the largest one's share of the 10 conversations under it
    And Judged reads 10, as the Topics card counts, not the 30 results

  @integration
  Scenario: The topics card shows Resolved from the outcome evaluation and lets the member change it
    Given another evaluation with a verdict shares conversations with the topics
    When the member opens the Results tab
    Then each topic reads its resolved share and the card says which evaluation it is from
    And picking another outcome reads the topics again with that evaluation

  @integration
  Scenario: Without an outcome the topics card hides Resolved
    Given no evaluation with a verdict shares conversations with the topics
    When the member opens the Results tab
    Then the topics card has no Resolved column and no outcome picker

  @integration
  Scenario: Clicking a topic opens the traces filtered to it
    Given a topic clustering evaluation with the topic "Refund requests"
    When the member clicks that topic
    Then the traces open filtered to this evaluation's results labelled "Refund requests"
    And the trace time reaches back one batch window and the 7 windows a late batch catches up on
    And only this evaluation's runs inside the window count, so a label from an older run brings no trace in

  @integration
  Scenario: A topics read that fails says so and offers to retry
    Given the topics read fails
    When the member opens the Results tab
    Then the topics card says the topics could not be loaded and offers to try again
    And the Results tiles read unavailable rather than loading

  @integration
  Scenario: A topics refetch that fails keeps the topics already shown
    Given the topics card already shows its topics
    When reading them again fails
    Then the error and its retry sit above the topics, which stay shown
