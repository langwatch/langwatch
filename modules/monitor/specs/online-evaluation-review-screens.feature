Feature: Reviewing an online evaluation's results on its page
  As a team member responsible for a judge
  I want to review its results where I read them
  So that the page shows how often it agrees with us

  Behind release_online_evaluations_editor; the page is otherwise as it was.

  @integration
  Scenario: The page has a Results and a Review tab
    Given a person opens an online evaluation
    Then it opens on Results
    And Review is one click away

  @integration
  Scenario: An online evaluation with no reviews explains them
    Given an online evaluation with no reviews
    When a person opens Review
    Then it reads "No reviews yet" with a button to start a review batch
    And no agreement number shows

  @integration
  Scenario: A person reviews a batch result by result
    Given an open batch
    When a person agrees with one result and corrects another
    Then each shows as reviewed with who reviewed it
    And the batch says how many are left before it can finish

  @integration
  Scenario: A small batch says why it is small
    Given a judge changed a moment ago, so its version has 3 results
    When a person reviews a batch of them
    Then it says that version of the judge had only 3 results to review

  @integration
  Scenario: A finished batch shows the agreement number
    Given a finished batch with 36 agreed of 40 reviewed
    When a person opens Review
    Then it reads "Agrees with your reviews: 36 of 40"
    And it says how many disagreements it had

  @integration
  Scenario: The judge's examples can be read and removed
    Given a judge holding two examples
    When a person removes one in Review
    Then the other one is left

  @integration
  Scenario: Someone who may only view reads reviews without changing them
    Given a person who may not edit online evaluations
    When they open Review
    Then there is no button to start or finish a batch, or to remove an example
