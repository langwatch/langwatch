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
  Scenario: A person takes back their own correction
    Given a batch result a person corrected, and one another person corrected
    When they open each
    Then they can agree with their own, and not with the other person's

  @integration
  Scenario: Another person's correction made before the batch shows on its result
    Given a result another person corrected before the batch, which the batch shows as not reviewed
    When a person opens it
    Then it says who corrected it, and to what, and there is no Agree
    And they can keep that correction as the review, or disagree themselves

  @integration
  Scenario: A result that no longer exists asks for no review
    Given an open batch with a result that no longer exists
    When a person opens Review
    Then its row says so, and the batch says how many are gone
    And the next result to review opens in its place
    And opening it offers neither Agree nor Disagree

  @integration
  Scenario: A correction made before the batch shows on its result
    Given a result a person corrected before the batch, which the batch shows as not reviewed
    When they open it
    Then it says how they corrected it, and that Agree deletes that and the example made from it
    And they can agree only once the result is read as it is now
    And agreeing names the correction shown, so another one is never deleted

  @integration
  Scenario: A batch with enough reviews can be finished
    Given a batch of 25 results with 20 reviewed
    When a person opens Review
    Then it says they can finish now
    And Finish batch finishes it

  @integration
  Scenario: A result far down a long batch opens in view
    Given an open batch of 40 results
    When a person clicks a row near its end
    Then that result opens above the list with its number, and the page scrolls to it
    And its row is marked as the open one
    And opening Review alone scrolls nothing

  @integration
  Scenario: A save that ends late leaves the open result alone
    Given a person who opened another result while a review was saving
    When the save ends
    Then the result they opened stays open

  @integration
  Scenario: The judged text reads as a preview or says it is not here
    Given a result whose text was kept as a preview, and one whose text was not kept
    When a person opens each
    Then the first shows its preview
    And the second says to open the trace

  @integration
  Scenario: Reviews stay on screen when reading them again fails
    Given a person reading Review
    When reading the reviews again fails
    Then the error shows above the reviews it had

  @integration
  Scenario: A judge that was full takes an example once one is removed
    Given a result whose judge holds all the examples it can
    When a person removes an example in Review
    Then the result is read again, so the form offers the example

  @integration
  Scenario: A correction whose example fails stays open on its result
    Given an open batch and a judge that cannot take the example
    When a person corrects a result and adds it as an example
    Then the correction counts as reviewed
    And the same result stays open, saying the judge did not get the example

  @integration
  Scenario: A result with a verdict and a label shows both
    Given an open batch with a result that failed as "unsolved"
    When a person opens Review
    Then the judge's answer reads "Fail: unsolved"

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
  Scenario: Teaching the judge reads its versions again
    Given an evaluator whose versions were already read
    When a person adds an example with a correction, or removes one in Review
    Then the evaluator's versions are read again, so the editor compares with the new one

  @integration
  Scenario: Examples that a deploy label keeps out of use say so
    Given an online evaluation that runs the judge's "production" label, on an older version
    When a person opens Review and removes an example
    Then the examples say which version holds them and which one runs
    And the removal says it takes effect once the label moves

  @integration
  Scenario: Someone who may not read annotations is offered no review of a result
    Given a person who may create annotations but not read them
    When they open a result of a batch
    Then they read the text that was judged
    And the result under review is not asked for, and there is no Agree or Disagree

  @integration
  Scenario: Someone who may only view reads reviews without changing them
    Given a person who may not edit online evaluations
    When they open Review
    Then there is no button to start or finish a batch, or to remove an example

  @integration
  Scenario: The automatic checks show what the last day found
    Given an online evaluation whose thumbs down were checked
    When a person opens Review
    Then it reads "31 of 34 thumbs down also failed here", with the day of the last check

  @integration
  Scenario: Automatic checks that found nothing say so
    Given an online evaluation not checked yet, one checked with no thumbs down to compare, and one that is off
    When a person opens each
    Then the first says the first check runs within a day
    And the second says no thumbs down was on a result that passed or failed
    And the third shows no checks

  @integration
  Scenario: Judging again is switched on with its cost in view
    Given a judge a stronger model can check
    When a person opens Review
    Then it names the model, about what it costs a day, and that it counts toward the daily cap
    And switching it on asks for that evaluation alone

  @integration
  Scenario: Judging again that is still on can be stopped on an evaluation that is off
    Given an evaluation that was switched off while judging again was on
    When a person opens Review
    Then it says nothing is judged again now, and offers to stop it
    And once stopped it no longer shows

  @integration
  Scenario: Checks that cannot be read again stay, with a retry
    Given the checks on screen and a later read of them that failed
    Then the checks stay, with the error and a retry beside them

  @integration
  Scenario: Judging again shows how often the stronger model agreed
    Given a judge whose results were judged again over the last days
    When a person opens Review
    Then it reads "Same answer on 118 of 130"
    And a check that stopped at the daily cap or a budget says so

  @integration
  Scenario: Judging again without a stronger model asks for one
    Given a project whose default models are no stronger than the judge's
    When a person opens Review
    Then it says to set a stronger default Judge model, and offers no switch

  @integration
  Scenario: Someone who may only view reads the checks without switching them
    Given a person who may not edit online evaluations
    When they open Review
    Then the checks show with no button to switch judging again on or off
    And someone who may not see costs is told who can switch it on
