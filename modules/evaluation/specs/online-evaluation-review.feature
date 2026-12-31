Feature: People review what an online evaluation answered
  As a team deciding whether to trust a judge
  I want to correct its results and review them in batches
  So that we know how often it agrees with us and it learns from where it does not

  Behind release_online_evaluations_editor. A correction is an annotation on the result; an
  example is a copy of it on the judge; a review batch samples up to 40 results (ADR-283).

  # --- What the judge reads ---

  @unit
  Scenario: An LLM judge reads its examples before the result it judges
    Given a judge with an example that should have failed, noting "It mocks the customer"
    When it judges a trace
    Then the example's text and the corrected answer come before the trace
    And the note is the reasoning of that answer

  @unit
  Scenario: A judge that scores or picks a label reads its examples as such
    Given a judge that scores, or one that picks a label, with an example of the right answer
    When it judges a trace
    Then the example answers that score or that label
    And an example without a note says a reviewer corrected it

  @unit
  Scenario: A decision model reads a score example on the scale it is asked on
    Given a decision model judge that scores from 0 to 1, asked from 1 to 10
    And an example that should have scored 1
    When it judges a trace
    Then its question says the example's answer is 10

  @unit
  Scenario: An example's answer follows which answer the judge fails on
    Given a pass/fail judge that fails on "true"
    And an example that should have failed
    When it judges a trace
    Then the example answers "true"

  @unit
  Scenario: Examples take at most a quarter of what a judge can read
    Given a judge with little room and several long examples
    When it judges a trace
    Then the newest examples that fit in a quarter of the room are sent
    And the rest are left out
    And a decision model's examples are counted as its request carries them, escapes included

  @unit
  Scenario: A decision model judge reads its examples in its question
    Given a decision model judge with an example that should have failed
    When it judges a trace
    Then its question carries the example's text, answer and note after the instructions

  @unit
  Scenario: A tested draft reads its examples as an online run does
    Given a judge with an example, tested in the editor before it is saved
    When the draft and an online run judge the same trace
    Then the model is asked the same thing, the example included

  @unit
  Scenario: Examples are read only while online evaluations are on
    Given a decision model judge with an example
    And release_online_evaluations_editor is off
    When it judges a trace
    Then its question carries no examples

  # --- Correcting a result ---

  @unit
  Scenario: A person corrects a result
    Given a result that passed
    When a person says it should have failed, with a note
    Then their correction is kept as an annotation on that result

  @unit
  Scenario: Correcting the same result again changes the correction
    Given a person already corrected a result
    When they correct it again with another note
    Then their one annotation carries the new note

  @unit
  Scenario: A correction that agrees with the result is refused
    Given a result that passed
    When a person corrects it to passed
    Then it is refused, naming the answer

  @unit
  Scenario: A score outside the judge's range is refused
    Given a result of a judge that scores from 0 to 1
    When a person corrects it to 50
    Then it is refused, naming the range

  @unit
  Scenario: A result with no answer cannot be corrected
    Given a result that failed to judge, was skipped, or belongs to no trace
    When a person corrects it
    Then it is refused, saying there is no answer to correct

  @unit
  Scenario: Nothing is corrected or reviewed while online evaluations are off
    Given release_online_evaluations_editor is off
    When a person corrects a result or starts a review batch
    Then both are refused

  @unit
  Scenario: A category result is corrected to a label its own version could give
    Given a result of version 2 of a category judge whose labels changed since
    When a person corrects it
    Then it takes the labels of version 2 alone

  # --- Turning a correction into an example ---

  @unit
  Scenario: A correction becomes an example with the text that was judged
    Given a person corrected a result of a judge
    When they add it as an example
    Then the judge holds the judged text, their answer and their note
    And the answer says how many examples the judge holds and at which version

  @unit
  Scenario: Text the person may not read makes no example
    Given a correction on a result whose text the person may not read in full
    When they add it as an example
    Then it is refused, saying the text cannot be read
    And the judge is unchanged

  @unit
  Scenario: A person who may not see tool calls reads no judged text
    Given a person who may read inputs and outputs, but no tool calls
    When they open a result, or the examples of its judge
    Then they get no reasoning and no judged text
    And their correction makes no example

  @unit
  Scenario: A person an attribute is restricted from reads no judged text
    Given a person who may read inputs, outputs and tool calls, but not every attribute
    When they open the examples of a judge, or add their correction as an example
    Then they get no judged text, which can quote the attribute, and no example is made

  @unit
  Scenario: Reading a result under review, or making an example, asks to read annotations
    When a person opens a result to review, or adds a correction as an example
    Then it asks for annotations:view, as reading the correction itself does

  @unit
  Scenario: Only a correction of a result makes an example
    Given a comment on a span, and a comment on a result that corrects nothing
    When a person adds either as an example
    Then it is refused

  @unit
  Scenario: A person takes an example off the judge
    Given a judge holding the example of a correction
    When a person removes it
    Then the judge no longer holds it
    And the answer says how many it holds and at which version

  @unit
  Scenario: An example follows the correction it was made from
    Given a judge holding the example of a correction
    When the correction is changed on the result
    Then the judge's example has the new answer and note, before the change is answered
    And a change among the trace's annotations reaches the example soon after
    And deleting the correction, or clearing what it corrects, takes the example off
    And so it is once the result or its online evaluation is gone
    And a comment on anything else changes no judge

  @unit
  Scenario: The corrections of an evaluator's results are listed as examples
    Given two people corrected results of an evaluator, and one corrected another evaluator's
    When a person opens the evaluator to add examples
    Then its own corrections are listed, newest first
    And each has the judged text, the answer it should have had and the note

  @unit
  Scenario: Corrections left out of the list are said to be
    Given an evaluator with 31 corrected results
    When a person opens it to add examples
    Then its newest 30 are listed, and the answer says there are older ones
    And so it does when the project's newest 200 corrections are of other evaluators

  @unit
  Scenario: The corrections are listed for a member who may read annotations
    Given a member who may change evaluators and read traces but not annotations
    When they ask for an evaluator's corrections
    Then they are refused, as each carries a teammate's note

  @unit
  Scenario: The corrections to pick examples from follow a correction changed elsewhere
    Given a person picking examples from an evaluator's corrections
    When a correction is made, changed or deleted elsewhere
    Then the corrections are read again

  @unit
  Scenario: Corrections whose text cannot be read are not offered as examples
    Given a corrected result whose text the person may not read, or which is gone
    When they open the evaluator to add examples
    Then that correction is not listed
    And a long text is listed cut to what an example keeps

  @unit
  Scenario: The Review tab is read again when a correction changes elsewhere
    Given a person reading the Review tab
    When an annotation is changed or deleted among a trace's annotations
    Then the tab's reviews and examples are read again

  @unit
  Scenario: A result says whether its judge can learn from it
    Given results of a judge, of a code evaluator and of no online evaluation
    Then the judge's result can become an example
    And the other two can be corrected but become no example

  @unit
  Scenario: An online evaluation held on a label does not read the new example yet
    Given an online evaluation that runs the judge's "production" label
    When a correction is added as an example
    Then the answer says the example is on a newer version than the one it runs

  @unit
  Scenario: The Review tab lists the examples a person can change
    Given an online evaluation that runs the judge's "production" label at version 3
    And the judge's version 4 holds an example
    When a person opens Review
    Then the example is listed as version 4's, which adding and removing change
    And it says the online evaluation runs version 3 until that label moves

  # --- Review batches ---

  @unit
  Scenario: A review batch samples the version's recent results
    Given 60 results of the judge's current version in the last 30 days
    When a person starts a review batch
    Then it holds 40 of them, each with the answer it gave

  @unit
  Scenario: An item judged twice in one batch window is sampled once
    Given a batch evaluation whose window judged one trace twice
    When a person starts a review batch
    Then the later result is in it and the older one is not

  @unit
  Scenario: One batch is open at a time
    Given an open review batch
    When another person starts one
    Then they get the open batch

  @unit
  Scenario: A batch needs results to review
    Given an online evaluation with no results of its current version
    When a person starts a review batch
    Then it is refused, saying there is nothing to review yet

  @unit
  Scenario: Agreeing and correcting both review a result
    Given an open batch
    When people agree with 18 of its results and correct 2
    Then the batch has 20 reviewed, 18 of them agreed

  @unit
  Scenario: An agreement never replaces another person's correction
    Given a result one person corrected, before the batch or during it
    When another person opens it
    Then it says who corrected it, and to what
    And keeping that correction counts the result as corrected, by the one who corrected it
    And a result both corrected counts as corrected by the first once the second takes theirs back

  @unit
  Scenario: Agreeing is refused when the corrections are not the ones shown
    Given a batch result a person opened
    When they agree, but it was corrected since, by them or by another person
    Then it is refused with online_evaluation_review_correction_changed
    And no correction is deleted and the result has no review from it
    And so it is when the person has two corrections of it, of which one was shown

  @unit
  Scenario: A person takes their own correction back
    Given a batch result a person corrected
    When the same person agrees with it
    Then the result counts as agreed
    And their correction is no longer on the trace, nor its example on the judge
    And so it is for a correction they made before the batch

  @unit
  Scenario: A batch finishes once enough of it is reviewed
    Given a batch of 40 results with 19 reviewed
    When a person finishes it
    Then it is refused, saying how many are left
    And with 20 reviewed it finishes

  @unit
  Scenario: A result that no longer exists does not hold a batch open
    Given a batch of 3 results, one of them deleted or past its retention before its review
    When the other two are reviewed
    Then the batch says the third no longer exists, and counts it as neither agreed nor corrected
    And it finishes with 2 reviews
    And a batch whose results are all gone finishes without a review, and gives no agreement number

  @unit
  Scenario: Results that cannot be read now are not taken as gone
    Given a batch of 3 results with two reviewed
    When its results cannot be read
    Then the batch still opens, needing 3 reviews
    And finishing it fails, so the batch stays open

  @unit
  Scenario: A review sent as the batch finishes is refused
    Given a batch with enough reviews
    When one person finishes it while another agrees with a result
    Then the agreement is refused, saying the batch is finished

  @unit
  Scenario: The agreement number comes from the last finished batch
    Given a finished batch with 36 agreed of 40 reviewed
    And a newer open batch
    Then the online evaluation agrees with its reviews 36 of 40

  @integration
  Scenario: Reviews recorded at the same moment are all kept
    Given an open batch in the database
    When two people review different results at the same moment
    Then the batch keeps both reviews
    And a second open batch for the same online evaluation is never written

  @integration
  Scenario: The sample reads one version's answered results
    Given results of two versions, skipped results and failed results
    When a sample is read for the newer version
    Then it holds that version's answered results alone, each with its trace
