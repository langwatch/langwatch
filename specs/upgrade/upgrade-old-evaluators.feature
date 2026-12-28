# An evaluator saved on an older release must judge the same after the upgrade, with the Python
# evaluator service gone. Harness: tools/upgradelab (`upgradelab evaluators`).
# The cases and the known gaps are tools/upgradelab/seed/evaluators.json.

Feature: Every evaluator saved before the upgrade judges the same after it
  As the maintainer removing the Python evaluator service
  I want one saved evaluator of every type judged before and after an upgrade
  So that a type nobody moved yet is known by name, and a moved type cannot change its results unseen

  Background:
    Given a case for each evaluator type with its settings, one sample it passes and one it fails
    And a type that is not moved yet holds a known gap with its reason and the work that closes it

  @unit
  Scenario: Every evaluator type the product lists or has retired has a case
    Given an evaluator saved before the upgrade can still name a type the product has retired
    When the cases are compared with the product's evaluator list and its retired types
    Then each type has exactly one case, and each case names a type the product lists or has retired
    And each sample fills every field the type requires
    And only types that can be guardrails are run as one

  @unit
  Scenario: A known gap says why it exists and what closes it
    When the cases are read
    Then a gap without a reason or without the work that closes it is refused
    And a place a case does not run in needs a reason too

  @unit
  Scenario: A type that judges the same before and after passes
    Given a type without a known gap
    When both samples get the same status, verdict, score and label on both releases, in every place it runs
    Then the type passes

  @unit
  Scenario: A changed result without a known gap fails the run
    Given a type without a known gap
    When one sample's verdict, score, label or status differs after the upgrade in one place
    Then the type fails, naming the place, the sample and both results

  @unit
  Scenario: A known gap that still differs is reported and does not fail the run
    Given a type with a known gap
    When its results differ after the upgrade
    Then the type is reported as a known gap with its reason

  @unit
  Scenario: A known gap that is closed fails the run until its line is removed
    Given a type with a known gap
    When both samples judge the same on both releases in every place it runs
    Then the type fails, asking for its gap line to be removed

  @unit
  Scenario: A type the old release did not judge proves nothing
    Given a type whose case does not say the old release leaves it unjudged
    When the old release answers an error or a skip for one sample
    Then the type fails as not judged before the upgrade, whether or not it has a known gap

  @unit
  Scenario: A type that says it is unjudged fails once the old release judges it in any place
    Given a type whose case says the old release leaves it unjudged
    When the old release judges one sample in one place
    Then the type fails, naming that place and asking for its unjudged line to be removed

  @unit
  Scenario: A guardrail that starts to block text it cannot judge fails the run
    Given a type whose case says the old release leaves it unjudged, and whose guardrail let text through
    When the guardrail refuses a sample after the upgrade without judging it
    Then the type fails, with both answers of that sample

  @unit
  Scenario: Both samples must be told apart on the old release
    Given a type whose passing and failing sample get the same result on the old release
    When the results are compared
    Then the type fails as a case that proves nothing

  @unit
  Scenario: A type that gains a verdict must pass one sample and fail the other
    Given a type whose case says the old release answers a score and no verdict
    When the new release passes the passing sample and fails the failing one
    Then the type passes
    And any other verdict, or a verdict the old release gave too, fails the run

  @unit
  Scenario: The upgrade never changes what a person switched on or off
    Given online evaluations and guardrails, some switched off before the upgrade
    When one that was on is off after the upgrade, or one that was off is on
    Then the run fails, naming it, even for a type with a known gap

  @unit
  Scenario: An evaluator the upgrade leaves alone keeps its settings
    Given a saved evaluator whose type is the same after the upgrade
    When a setting it held has another value or is gone
    Then the run fails, naming the evaluator and the setting

  @unit
  Scenario: Only known gaps still call the Python evaluator service
    Given a recorder answering in place of the service after the upgrade
    When a type without a known gap calls it
    Then the run fails, naming the type and the number of calls
    And an evaluator type that has no case at all is refused in the same way

  @unit
  Scenario: The recorder names the evaluator each call was for
    When the new release calls the recorder for an evaluation, a redaction or topic clustering
    Then the recorder answers 503 and counts the call under its evaluator type or its path

  @unit
  Scenario: Head is not judged before the upgrade moved its evaluators
    Given the upgrade step that moves evaluators or the one that moves online evaluations is missing or not done
    When the upgraded release is about to be judged
    Then the run stops, naming the step

  @unit
  Scenario: An online sample is sent with an origin
    Given an old release that can miss the online evaluation of a trace whose origin is resolved later
    When a sample is sent for its online evaluation
    Then its trace arrives over OTLP and names the origin "application"

  @unit
  Scenario: An online sample that got no result is sent again
    Given a trace was sent for a sample and its online evaluation has not ended after three minutes
    When the run still waits for online results
    Then the sample is sent as a new trace, at most twice, and the report says how many were
    And the first of its traces that is judged ends the wait for that sample

  @unit
  Scenario: The wait for online results ends early when only unjudged types are left
    Given every type but the ones the old release never judges has its online results
    When two minutes have passed
    Then the run goes on without them

  @unit
  Scenario: A missing online result says what became of its run
    When a sample has no online result at the end of the wait
    Then its outcome says whether the online evaluation has no run or one that has not ended

  @unit
  Scenario: A dropped connection is asked again, any other error is not
    When the product answers that the evaluator cannot be reached, or that it is too busy to answer
    Then the sample is asked at most three times
    And a sample with any other error is asked once and keeps that error

  @unit
  Scenario: Two builds of one checkout never count as each other's
    Given an upgrade cell and an evaluators run that build different parts of one checkout
    When both run at one commit, in either order
    Then each build runs once
    And at another commit both run again
    And back at a commit whose output another build has replaced since, both run again

  @e2e @unimplemented
  Scenario: The previous release's evaluators are judged on both releases
    Given the previous release runs with its Python evaluator service, its execution engine and a stand-in for every model
    And its project holds one saved evaluator of every type
    And each one is used by an online evaluation, a guardrail where its type allows it, and an experiment
    And both samples are judged through the API and in each of those
    When the previous release stops, the service is removed and the new release upgrades the same stores
    Then both samples are judged again in the same places
    And the report lists each type as the same, as a known gap or as changed
    And the run fails when any type changed without a known gap
