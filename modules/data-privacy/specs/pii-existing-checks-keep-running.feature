Feature: PII checks from before the price keep running on the simple check

  From one moment on, a new PII evaluator or guardrail needs somebody to pay for the PII redaction
  model (pii-checks-need-a-payer.feature). The ones an organization already had never asked for
  that, so without a payer they run the simple check inside LangWatch, free
  (pii-local-evaluation.feature). An online evaluation with no saved evaluator, or given its first
  one by a later edit, is dated by itself. Any other check is dated by the versions of its saved
  evaluator, unless it kept its age when it was moved to a newer one. A check that names neither is
  dated by whether its organization ran PII checks before, refused ones included. What the evaluator and the online evaluation do with the answer:
  modules/evaluation/specs/pii-evaluator-on-model.feature and
  modules/monitor/specs/monitor-pii-switched-on.feature.

  Rule: A check is older than its price until the moment the price starts

    @unit
    Scenario: The moment the price starts holds in every time zone
      Given a price that starts at midnight UTC
      When checks were made that day in Amsterdam, before and after one in the morning there
      Then the one from before is older than the price, and the one from after is new

    @unit
    Scenario: A start that is no moment, or is still to come, leaves every check as it was
      Given a start that is mistyped, or a moment in the future
      When the age of a check made today is asked
      Then it is older than the price

    @unit
    Scenario: A check that keeps its age is older than any price
      Given an older check that was moved to an evaluator made after the price
      When its age is asked
      Then it is older than the price, whatever its evaluator's versions say

  Rule: A saved evaluator is dated by its versions

    @unit
    Scenario: An evaluator that detected PII before the price stays an older one
      Given an evaluator with a version from before the price that detects PII
      When a later version is saved, with PII detection or with an LLM judge
      Then it still counts as one that detected PII before the price

    @unit
    Scenario: An evaluator that detects PII only since the price is new
      Given an evaluator made after the price started, or one from before that was an LLM judge then
      When it detects PII, or it is a copy of an evaluator from before
      Then it counts as new

    @unit
    Scenario: The age of an evaluator is read once a minute
      Given a saved evaluator whose checks are refused without a payer
      When its age is asked many times within a minute
      Then its versions are read once, and again after a minute or after a read that failed

  Rule: A check that names no evaluator is dated by its organization

    @unit
    Scenario: An organization that ran PII checks before the price is known by its use
      Given an organization whose PII evaluators or guardrails checked a text the day before the price started
      When it is asked whether it ran checks before the price
      Then the answer is yes
      And it is no where only calls to the /v1/pii API ran, which never get the simple check

    @unit
    Scenario: An organization whose PII checks were refused before the price is known by them
      Given an organization on the free plan whose PII evaluator or guardrail was only ever refused
      When it is asked, months after the price started, whether it ran checks before
      Then the answer is yes, since a refused check is counted as its use

    @unit
    Scenario: A refusal from after the price started does not make an organization older
      Given an organization on the free plan whose first check was refused after the price started
      When it is asked whether it ran checks before the price
      Then the answer is no

    @unit
    Scenario: Until the price starts every organization counts as one that ran PII checks
      Given an organization that never ran a PII check
      When it is asked before the price starts, and again after
      Then the answer is yes before, so its first call runs the simple check and is kept as its use
      And it is no after

    @unit
    Scenario: An organization that ran its first PII check later is new
      Given an organization whose first check ran on the day the price started, or that only masks traces
      When it is asked whether it ran checks before the price
      Then the answer is no

    @unit
    Scenario: An operator names an organization whose checks are older than the use that is kept
      Given an organization whose use from before the price is not kept, or was refused and not counted
      And release_pii_checks_existing is on for it
      When it is asked whether it ran checks before the price
      Then the answer is yes

    @unit
    Scenario: A new check of an organization an operator named needs a payer all the same
      Given an organization without a payer, and release_pii_checks_existing on for it
      When it makes a PII evaluator, an online evaluation and a guardrail after the price started
      Then the online evaluation and the guardrail are asked for the plan or the price, as without the flag
      And a check by the new evaluator, online evaluation or guardrail runs nothing
      But its direct API call that names no saved evaluator is answered by the simple check
