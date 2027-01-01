Feature: The PII evaluator and guardrail run on the LangWatch PII model

  As an organization that checks its agents for personal data
  I want the PII evaluator and the PII guardrail to detect with the LangWatch PII model
  So that a check finds what Strict redaction finds, and is billed the same way

  ADR-213. The evaluation module asks data-privacy's `evaluatePiiOnModel` for each
  `presidio/pii_detection` call. data-privacy sends every check to the model: a paid organization
  on Cloud, billed per character at the PII rate (ADR-201), or a licensed one self-hosted. An
  organization on the free plan is refused with an upgrade error. Presidio never answers a check: a model failure ends the evaluation in error, and a guardrail follows its on-error policy.
  On a deployment with no model, the simple check inside LangWatch answers every check.

  Rule: A paid organization's check runs on the model and is billed

    @unit
    Scenario: A paid organization's evaluator text is answered by the model and billed per character
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of 40 characters
      Then the model answers the check
      And one priced fact of 20,000 nano dollars is recorded for the organization and the project
      And Presidio is not called

    @unit
    Scenario: No model flag or price acceptance is asked for an evaluator check
      Given a Cloud organization on a paid plan without the model flag and without an accepted price
      When the PII evaluator checks a text
      Then the model answers the check and the call is billed

    @unit
    Scenario: Two checks of the same text are billed as two calls
      Given a Cloud organization on a paid plan
      When the PII evaluator checks the same text twice
      Then two priced facts with different request ids are recorded

    @unit
    Scenario: The evaluator's own entities and threshold are what the model is asked for
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text with only email addresses enabled and a threshold of 0.8
      Then the model is asked for email addresses only, at a threshold of 0.8

    @unit
    Scenario: A licensed self-hosted organization's check runs on the model unpriced
      Given a self-hosted organization with an Enterprise licence
      When the PII evaluator checks a text
      Then the model answers the check
      And the call is recorded at price zero

  Rule: A check from before the price keeps running without a payer, on the simple check

    Which checks those are is data-privacy's answer
    (modules/data-privacy/specs/pii-existing-checks-keep-running.feature). The simple check is the
    one inside LangWatch (modules/data-privacy/specs/pii-local-evaluation.feature).

    @unit
    Scenario: An older PII check without a payer is answered by the simple check
      Given an organization on the free plan, or one with a plan whose price is not accepted
      And a saved PII evaluator from before the price, or a PII check that names no evaluator in an organization that ran some before
      When an evaluation, a guardrail or a direct call checks a text with an email address
      Then the email address is found and the check does not pass, at no cost
      And the model is not called and nothing is charged

    @unit
    Scenario: An online evaluation without a saved evaluator is dated by itself
      Given an organization without a payer and an online evaluation that names no saved evaluator
      When it checks a text
      Then the simple check answers when the online evaluation is from before the price
      And one made later is refused

    @unit
    Scenario: An older online evaluation that got its evaluator by an edit stays an older one
      Given an older online evaluation with no saved evaluator, in an organization without a payer
      When an edit after the price gives it a saved evaluator, and it checks a text
      Then the simple check answers

    @unit
    Scenario: An older PII evaluation moved to a newer PII evaluator stays an older one
      Given an online evaluation or gateway guardrail older than the price, in an organization without a payer
      When it was moved to a PII evaluator made after the price, and it checks a text
      Then the simple check answers

    @unit
    Scenario: An LLM judge that became PII detection counts from the change
      Given an online evaluation with no saved evaluator that was an LLM judge before the price
      When it was turned into PII detection after it, and its queued run is executed
      Then the run is dated by the change

    @integration
    Scenario: A guardrail called by its slug is dated by its online evaluation
      Given an older PII guardrail with no saved evaluator
      When the guardrails API is called with its slug
      Then the run is dated by when the guardrail was made, not by its organization

    @unit
    Scenario: A scenario run names the saved evaluator it runs
      Given a scenario with a saved PII evaluator attached
      When a finished run is graded
      Then the check names the evaluator, so its age is known

    @unit
    Scenario: A test or a new score of an older evaluator is answered by the simple check
      Given an organization without a payer, and a saved PII evaluator from before the price
      When a member tests it on traces or rows, or scores a trace with it again
      Then the run names the evaluator, and the simple check answers

    @unit
    Scenario: A test of a moved check is dated by its online evaluation
      Given an organization without a payer, and PII detection that kept its age when it moved to a newer evaluator
      When a member tests or backtests it in the editor
      Then the simple check answers, as it does online
      And an age that cannot be read is the evaluator's own

    @unit
    Scenario: A check whose age cannot be read is checked, not let through
      Given an organization without a payer, and an evaluator or a use that cannot be read
      When a guardrail checks a text with an email address
      Then the simple check answers and the guardrail does not pass

    @unit
    Scenario: The simple check names what it did not look for
      Given an older PII check without a payer
      When it asks for something the simple check does not know, or a name in a script it has no list for
      Then the result says what was not checked
      And it is skipped, not passed, when nothing it asks for could be looked for

    @unit
    Scenario: A guardrail that could not look for anything ends in error
      Given an older PII guardrail without a payer that asks only for names
      When it checks a text in a script the simple check has no names for
      Then the result is an error that says what it could not look for, never a skip that passes

    @unit
    Scenario: A check that could not look for anything says what to change
      Given an older PII check without a payer, or any on a server without the PII model
      When it asks only for names and the text is in a script the simple check has no names for
      Then its text says what it could not look for, by the editor's own labels such as "person names"
      And it names a type to add, and how this organization gets the PII model
      And the evaluate API gives that text as the hint too, and it is stored uncut

    @unit
    Scenario: What the simple check found counts, also when it could not look everywhere
      Given an older PII check without a payer that asks only for names
      When it checks a text with an English name and some letters of another script
      Then the check does not pass, and the result says names were not checked everywhere

    @unit
    Scenario: Paying and the monthly maximum are not changed by a check's age
      Given an older PII evaluator
      When its organization pays, or reached its monthly maximum, or the model fails
      Then the model answers, the check is skipped with that reason, or it ends in error, as for a new one

    @unit
    Scenario: A queued PII evaluation names its evaluator and its own age
      Given an online evaluation that runs a saved PII evaluator
      When its queued run is executed
      Then the run names the evaluator and leaves the date to it
      And without one, or with a first one an edit gave it later, the run is dated by the online evaluation

  Rule: A new check with no payer is skipped

    Who pays is data-privacy's answer (modules/data-privacy/specs/pii-checks-need-a-payer.feature).

    @unit
    Scenario: A check with no payer is skipped with the reason
      Given an organization whose traces LangWatch pays for, and whose PII checks need a payer
      When the PII evaluator checks a text
      Then the evaluation is skipped, neither an error nor a pass
      And its details say an admin can accept the price in Settings, Data privacy

    @unit
    Scenario: A guardrail check with no payer is a skip, counted as a guardrail
      Given an organization whose traces LangWatch pays for, and whose PII checks need a payer
      When its PII guardrail checks a request
      Then the guardrail gets a skipped result, which lets the text through unchecked
      And staff see it counted as a guardrail

    @unit
    Scenario: A check with no payer stays skipped on text that was already redacted
      Given an organization whose traces LangWatch pays for, and whose PII checks need a payer
      When its PII check reads a text that holds a redaction marker
      Then the evaluation is still skipped with the reason, not failed for the marker

    @unit
    Scenario: The picker says how to turn the PII evaluator on
      Given an organization with no payer for PII checks
      When the evaluator picker lists the PII evaluator
      Then it is unavailable, with the reason and a link to Data privacy
      And where the plan cannot be charged yet, with a link to contact us

    @integration
    Scenario: A disabled PII evaluator card links to where it is turned on
      Given an evaluator picker where the PII evaluator is unavailable with a link
      When the member looks at its card
      Then it says why and links there, and cannot be picked

  Rule: An organization without a paid plan is told to upgrade

    @unit
    Scenario: A Cloud organization on the free plan is refused with an upgrade error
      Given a Cloud organization on the free plan that is not on the free list
      When the PII evaluator checks a text
      Then the check is refused with the code pii_model_plan_required
      And the model is not called and nothing is recorded

    @unit
    Scenario: A self-hosted organization without the Enterprise licence is refused with an upgrade error
      Given a self-hosted organization without an Enterprise licence
      When the PII evaluator checks a text
      Then the check is refused with the code pii_model_plan_required

    @unit
    Scenario: An online PII evaluation without the plan is skipped, not failed
      Given an online PII evaluation of an organization without the paid plan or the Enterprise licence
      When it runs for a trace
      Then the run is skipped, says what PII detection needs and carries the reason "pii_model_plan_required"
      And it never counts toward the monitor's error rate, so it does not pause the evaluation
      And a backfill can still judge that trace once the organization has the plan

    @unit
    Scenario: The refusal reaches the caller instead of a Presidio result
      Given data-privacy refuses the check with the code pii_model_plan_required
      When the evaluation runs
      Then the evaluation fails with the code pii_model_plan_required
      And langevals is not called

    @integration
    Scenario: The evaluator drawer tells a free organization that PII detection needs a paid plan
      Given a Cloud organization on the free plan
      When a user picks PII detection in the evaluator drawer
      Then the drawer says PII detection needs a paid plan and links to the plans page

    @unit
    Scenario: An organization without a plan is refused whatever the text
      Given a Cloud organization on the free plan and not on the free list
      When data-privacy is asked to check an empty text or one of only whitespace
      Then the check is refused with the code pii_model_plan_required
      And the model is not called

  Rule: A check the model does not answer ends in error, never on Presidio

    @unit
    Scenario: A model failure ends the check in error and is not billed
      Given a Cloud organization on a paid plan
      And the model fails the call and its one retry
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed
      And nothing is recorded and Presidio is not called

    @unit
    Scenario: A model call that fails is tried once more before the check fails
      Given a Cloud organization on a paid plan
      And the model fails one call with an error or a timeout, a single call's timeout being the third in a row
      When the PII evaluator checks a text
      Then the model is called once more, with a fresh time cap, while the caller's deadline holds
      And of a long check only the piece that failed is sent again
      And the check is answered from that retry and billed once
      And a check stopped by the caller's deadline or met by an open breaker is not retried
      And a single-call check whose timeout is the first or second in a row fails as timeout without a retry, while a piece of a long check is still sent again

    @unit
    Scenario: A throttled check waits for room and is sent again until the model answers
      Given a Cloud organization on a paid plan
      And the model throttles the call several times, then has room
      When the PII evaluator checks a short text
      Then the call waits a quarter of a second, then twice as long each time up to 4 seconds, plus a jitter of up to as much again
      And the check is answered and billed once

    @unit
    Scenario: A throttled piece of a long check waits for room and uses up none of its tries
      Given the model throttles one piece of a check more often than its two tries, then has room
      When the PII evaluator checks a long text
      Then only that piece waits and is sent again, with the waits of a short check
      And when it is then refused once, it is still sent once more
      And the check is answered

    @unit
    Scenario: A check still throttled at its caller's deadline fails as a timeout
      Given the model throttles every call
      When the PII evaluator checks a short or a long text with a deadline of 15 seconds
      Then data-privacy answers at 15 seconds that the check failed as a timeout
      And nothing is sent after it, nothing is billed and Presidio is not called

    @unit
    Scenario: Throttles never open the breakers of checks
      Given the model throttled every call of earlier checks, short and long
      When the PII evaluator checks a text after them
      Then the model is called
      And a throttled call that was the one try after a cool-down lets the next call try

    @unit
    Scenario: Three timeouts in a row open the breaker, so the next check fails without a call
      Given a Cloud organization on a paid plan
      And the model timed out on the last three checks, the third of which opened the breaker, and on that check's retry
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed with the breaker open

    @unit
    Scenario: A check past the caller's deadline fails as a timeout and leaves the breaker alone
      Given a Cloud organization on a paid plan
      And the caller's deadline has passed when the model call ends
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed as a timeout, even if the model answered late
      And nothing is billed
      And the next check still calls the model

    @unit
    Scenario: A check whose retry the caller's deadline ends fails as a timeout
      Given a Cloud organization on a paid plan
      And the model refuses the first call and the caller's deadline passes before or during the retry
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed as a timeout, not by the first call's reason

    @unit
    Scenario: A check already past its deadline never reaches the model or the breaker
      Given the caller's deadline passed before the model is called
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed as a timeout without a call
      And the next check calls the model

    @unit
    Scenario: An old probe's answer does not close a breaker opened after it
      Given the breaker opened again while its earlier probe was still running
      When the earlier probe answers
      Then the breaker stays open until the next cool-down's own probe answers

    @unit
    Scenario: A probe its caller's deadline ends lets the next call try the model at once
      Given the breaker's cool-down has passed and a check is the one call that tries the model
      When the check's own deadline ends that call
      Then the breaker stays open and the next call tries the model without a new cool-down
      And a cool-down a later failure opened is not cut short

    @unit
    Scenario: A probe the model answers after the caller's deadline closes the breaker
      Given the breaker's cool-down has passed and a short check is the one call that tries the model
      When the model answers it after the check's own deadline
      Then the check fails as a timeout, is not billed and is not retried
      And the breaker closes, as it does for a long check, and the next calls go to the model

    @unit
    Scenario: A retry its caller's deadline ends keeps the cool-down its own timeout opened
      Given a check's call timed out, which opened the breaker, and its retry is running
      When the check's own deadline ends the retry
      Then the next call is refused until the cool-down has passed

    @unit
    Scenario: A call that fails during the retry does not keep the breaker open
      Given a call timed out, which opened the single-call breaker, and its retry is running
      When a call sent before the breaker opened fails too
      And the retry is answered
      Then the breaker closes and the next call goes to the model

    @unit
    Scenario: A cut check never waits for an open breaker
      Given every check slot of the process is taken
      When a cut check meets an open check breaker, or other calls open it while the check waits
      Then the check fails as breaker_open at once, before any slot is freed, without a call
      And a check that already sent calls stops the same way before its next call

    @unit
    Scenario: A piece that failed before the breaker opened names its own failure
      Given a piece of a long check timed out and the check breaker opens before its retry
      When the check ends without the retry
      Then it fails as a timeout, its first failure, as a short check does

    @unit
    Scenario: A long check refused by a full slot queue fails as busy
      Given every check slot of the process is taken and its slot queue is full
      When the PII evaluator checks a long text
      Then data-privacy answers that the check failed as busy without a call
      And the breaker is not opened

    @unit
    Scenario: A caller who stops while the organization's plan is read is answered at once
      Given the organization's plan is still being read for a check
      When the caller stops the check
      Then data-privacy answers that the check failed as a timeout without waiting for the plan
      And the model is not called

    @unit
    Scenario: A deployment without the model fails the check
      Given a deployment that names no PII model
      When the PII evaluator checks a text
      Then data-privacy answers that the check failed as not configured

    @unit
    Scenario: A check with no payer names why, so a backfill can judge its trace later
      Given PII detection whose price is not accepted, cannot be charged or needs a paid plan
      When it checks a text
      Then the skip carries its own reason, and a backfill counts the trace as not judged

    @unit
    Scenario: A PII check on a deployment without the model is answered by the simple check
      Given a self-hosted deployment that names no PII model, with or without the licence
      When an online PII evaluation or a guardrail checks a text, a new one too
      Then the simple check answers it, at no cost and never as an error
      And the picker offers the PII evaluator, and says that the simple check runs

    @unit
    Scenario: A failed check ends the evaluation in error status
      Given data-privacy answers that the check of a model that is set up failed
      When the evaluation runs
      Then the result has the error status and names the reason
      And langevals is not called

    @unit
    Scenario: A PII guardrail check whose model call failed is an error decision
      Given data-privacy answers that the check failed
      When the gateway runs a PII guardrail check
      Then the check's result has the error status, so the guardrail's on-error policy decides

  Rule: A PII guardrail on the evaluate API blocks when its check fails, not when it cannot run

    The evaluate API's guardrail mode answers `passed: true` for most evaluators that error, so a
    judge outage does not block the caller's traffic. A PII check whose model failed has not read the
    text, so letting it through would leak exactly what the guardrail is there to stop. A new one
    that cannot run at all is skipped instead: a price that was never accepted must not stop the
    caller's traffic.

    @integration
    Scenario: A PII guardrail whose model fails still blocks
      Given a deployment whose PII model is set up and does not answer
      When the guardrails API checks a text with PII detection
      Then the answer has the error status and passed is false, with the editor flag on or off

    @integration
    Scenario: A PII guardrail that is not paid for lets text through
      Given a new PII guardrail of an organization without the paid plan or the licence, or whose PII checks have no payer
      When the guardrails API or the gateway checks a text with PII detection
      Then the answer is skipped with passed true, with the editor flag on or off
      And the details say what PII detection needs
      And a direct evaluate call outside a guardrail still fails with pii_model_plan_required

    @integration
    Scenario: A switched-off PII guardrail lets text through
      Given a saved PII evaluator whose only guardrail is switched off, and an online evaluation of it that is on
      When the guardrails API is called with the guardrail's slug or with "evaluators/" and the evaluator's
      Then the answer is skipped with passed true, whatever the text and with the editor flag on or off
      And nothing runs and nothing is billed

    @integration
    Scenario: A PII evaluator with a guardrail still on runs
      Given a saved PII evaluator with one guardrail on and one off, or with none
      When the guardrails API is called with the evaluator's slug
      Then the evaluator runs

    @integration
    Scenario: A switched-off guardrail is judged by the evaluator it runs now
      Given a switched-off guardrail whose evaluator was changed since, from PII detection to an LLM judge or the other way round
      When the gateway asks whether it lets text through
      Then it does only when the evaluator is PII detection now

    @integration
    Scenario: Another evaluator called by its slug ignores its switched-off guardrails
      Given a saved evaluator that is not PII detection, whose only guardrail is switched off
      When the guardrails API is called with the evaluator's slug
      Then the evaluator runs

    @integration
    Scenario: Another evaluator's guardrail that errors still passes
      Given an exact match guardrail whose evaluator errors
      When the guardrails API runs it
      Then the answer has the error status and passed is true

    @integration
    Scenario: A guardrail whose evaluator ran out of time does not pass
      Given a guardrail that is not PII detection and whose evaluator timed out
      When the guardrails API runs it, whatever release_online_evaluations_editor says
      Then the answer has the error status and passed is false
      And an evaluator whose judge already asked its second model is not run again
      And it stays not passed when its cost cannot be recorded

    @unit
    Scenario: A guardrail whose request timed out does not pass in the Python SDK
      Given the evaluate API answers 504 or the request runs out of time, on any of its tries
      And a later try fails, or answers with the error status
      When the Python SDK runs any evaluator as a guardrail
      Then the result has the error status and passed is false
      And a later try that judged the text keeps its own verdict

    @unit
    Scenario: A guardrail whose request timed out is not recorded as passed by the TypeScript SDK
      Given the evaluate API answers 504 or the request runs out of time
      When the TypeScript SDK runs any evaluator as a guardrail
      Then the call throws
      And the guardrail span records the error status with passed false

    @unit
    Scenario: A PII guardrail whose request fails does not pass in the Python SDK
      Given the evaluate API cannot be reached or answers with a server error
      When the Python SDK runs presidio/pii_detection as a guardrail
      Then the result has the error status and passed is false

    @unit
    Scenario: Another guardrail whose request fails still passes in the Python SDK
      Given the evaluate API cannot be reached or answers with a server error
      When the Python SDK runs another evaluator as a guardrail
      Then the result has the error status and passed is true

    @unit
    Scenario: A PII guardrail whose request fails is not recorded as passed by the TypeScript SDK
      Given the evaluate API cannot be reached or answers with a server error
      When the TypeScript SDK runs presidio/pii_detection as a guardrail
      Then the call throws
      And the guardrail span records the error status with passed false

    @unit
    Scenario: Another guardrail whose request fails is still recorded as passed by the TypeScript SDK
      Given the evaluate API cannot be reached or answers with a server error
      When the TypeScript SDK runs another evaluator as a guardrail
      Then the call throws
      And the guardrail span records the error status with passed true

  Rule: A check over 1,000 characters is cut into pieces that run at the same time

    The model's time grows with the length of a call, so a check is sent in pieces of at most 1,000
    characters that overlap by 200. The pieces have 40 slots per process, at most 10 of them at once
    for one check, and a breaker of their own, so trace redaction and checks do not hold each other up.

    @unit
    Scenario: A check of 1,000 characters is one call and one of 1,001 is cut
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of 1,000 characters and one of 1,001
      Then the first is one call and the second is two
      And a value at the end of either text is answered at its own place

    @unit
    Scenario: A check of 8,001 characters is cut as one of 8,000 is
      When the PII evaluator checks a text of 8,000 characters and one of 8,001
      Then both are cut into ten pieces of at most 1,000 characters

    @unit
    Scenario: The pieces of a check run at the same time
      Given the model takes about two seconds for a piece
      When a guardrail checks a text of 8,000 characters
      Then its ten calls are in flight together
      And the check is answered when one call's time has passed

    @unit
    Scenario: A value across a cut is whole in one piece of a check
      Given a name or an address that stands across a cut, wide gaps between its words included
      When the PII evaluator checks the text
      Then one piece holds the whole value
      And the value is answered once

    @unit
    Scenario: A name found in one piece of a check is found in its other pieces
      Given the model finds "Ana Silva" in the first piece and nothing on a bare "Ana" in the last
      When the PII evaluator checks a text of about 3,000 characters
      Then both are answered as a person and masked

    @unit
    Scenario: A guardrail is answered while every slot of trace redaction is taken
      Given a long trace span whose calls hold every split slot of the process
      When a guardrail checks a text of 8,000 characters
      Then it is answered while the span's calls still run

    @unit
    Scenario: A very long check leaves slots for a short one
      Given a check of 300,000 characters is running with ten calls at once
      When a guardrail checks a text of 8,000 characters
      Then its ten calls start at once, beside the ten of the long check
      And at most 40 calls of checks run at once, the rest waiting for a slot

    @unit
    Scenario: Checks their callers stopped give their slots back within seconds
      Given the callers of four checks stop waiting after 800 milliseconds or 15 seconds, with all 40 slots taken
      When a guardrail checks another text
      Then its calls start five seconds after the callers stopped, not a minute
      And not before, as the model may still be running the stopped ones

    @unit
    Scenario: Failing long spans do not fail a check, nor failing checks a span
      Given the model throttles every piece of a long trace span, so the split breaker is open
      When a guardrail checks a text of 8,000 characters
      Then it is answered
      And when the pieces of checks time out instead, the next cut check fails as breaker_open
      And a long span and a check of 1,000 characters still go to the model

    @unit
    Scenario: A cut check is billed once, for the characters of its text
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of 5,000 characters
      Then one priced fact for 5,000 characters is recorded, the overlap of the pieces not counted

    @unit
    Scenario: A check fails as a whole when one of its pieces fails twice
      Given the model refuses one piece of a check and answers the others
      When a guardrail checks the text
      Then the piece is sent twice and data-privacy answers that the check failed with an error
      And nothing is billed and Presidio is not called

    @unit
    Scenario: A model endpoint that takes one request at a time gets long pieces
      Given a deployment whose model endpoint takes one request at a time
      When the PII evaluator checks texts of 1,001, 8,000 and 8,001 characters
      Then the first two are one call each
      And the third is sent in pieces of at most 4,000 characters, one after another

    @unit
    Scenario: A JSON text with escaped characters fails a check as it did in one call
      Given a JSON text of more than 1,000 characters with a value after an escaped line break
      When the PII evaluator checks it
      Then every value is answered, also from a piece that reads as JSON on its own
      And where each piece can be placed, the masked text is still valid JSON

  Rule: A check takes up to 1,000,000 characters

    @unit
    Scenario: A long evaluator text is split into pieces and their findings are merged
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of 12,000 characters
      Then the model is sent the text in pieces of at most 1,000 characters
      And the findings of every piece are merged in the text's own offsets
      And one priced fact for all 12,000 characters is recorded

    @unit
    Scenario: A text over 1,000,000 characters is refused as too long
      Given a Cloud organization on a paid plan
      When an evaluator, guardrail or API check sends a text of 1,000,001 characters that is not only whitespace
      Then the check is refused with the code pii_text_too_long and the status 413
      And the model is not called and nothing is recorded

    @unit
    Scenario: A text of exactly 1,000,000 characters is checked
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of 1,000,000 characters
      Then the model answers the check and every character is billed

    @unit
    Scenario: The too long refusal reaches the caller
      Given data-privacy refuses the check with the code pii_text_too_long
      When the evaluation runs
      Then the evaluation fails with the code pii_text_too_long
      And langevals is not called

    @unit
    Scenario: A long text is checked in as many pieces as it needs
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text of more than 100,000 characters
      Then the model is sent the text in pieces of at most 1,000 characters
      And one priced fact for every character is recorded

    @unit
    Scenario: A long text's findings count code points, as a short text's do
      Given a text over 1,000 characters that holds an emoji before an email address
      When the PII evaluator checks it
      Then the finding's offsets count the emoji as one character
      And the masked text replaces exactly the email address

    @unit
    Scenario: An empty text or one of only whitespace passes without a call
      Given a Cloud organization on a paid plan
      And a text that is empty, or holds only whitespace, of any length, over 1,000,000 characters included
      When the PII evaluator checks it
      Then it is answered with no finding, the model is not called and nothing is recorded

    @unit
    Scenario: A long text on a model endpoint that takes one request at a time is still checked
      Given a deployment whose model endpoint takes one request at a time
      When the PII evaluator checks a text of 12,000 characters
      Then its pieces are sent one after another and the check is answered

    @unit
    Scenario: A piece answered without a list of findings fails the whole check
      Given the model answers one piece of a long text without a list of findings
      When the PII evaluator checks the text
      Then data-privacy answers that the check failed and nothing is recorded

    @unit
    Scenario: Two kinds of finding on the same characters are both answered
      Given the model finds an email address and a person on the same characters of a long text
      When the PII evaluator checks the text
      Then both findings are answered, and a repeat from a piece's overlap is answered once
      And the masked text replaces those characters once

    @unit
    Scenario: A name found in one piece of a long check is a finding wherever else it stands
      Given the model finds "Ana Silva" in one piece of a long text and nothing on a bare "Ana" in another
      When the PII evaluator checks the text
      Then the bare "Ana" is answered as a person too, with a likelihood of 1, and is masked
      And a name the other piece found itself is answered once, with its own likelihood

    @unit
    Scenario: A name whose place cannot be trusted is not looked for in the rest of a long check
      Given a piece of a long text that names a person at offsets that cannot be trusted
      When the PII evaluator checks the text
      Then the person is answered over the whole piece and no other finding is added for that name

    @unit
    Scenario: A long text whose offsets cannot be trusted has findings and no masked text
      Given a piece of a long text the model may have unfolded as JSON before it looked
      Or a piece whose findings lie outside it or do not rebuild the model's own masked piece
      When the PII evaluator checks the text
      Then every finding of that piece is answered, its offsets covering the whole piece
      And no masked text is answered

    @unit
    Scenario: A short text whose offsets cannot be trusted keeps its findings and the model's masked text
      Given a text of 1,000 characters or less the model may have unfolded as JSON before it looked
      When the PII evaluator checks the text
      Then every finding is answered, its offsets covering the whole text
      And the masked text is the model's own

    @unit
    Scenario: A long check waits for a slot while the process is busy
      Given every check slot of the process is taken
      When the PII evaluator checks a text of 12,000 characters
      Then no call is sent while the slots stay taken
      And the check is answered once a slot is freed

    @unit
    Scenario: A long check still waiting at the caller's deadline fails as a timeout
      Given every check slot of the process is taken
      When the PII evaluator checks a text of 12,000 characters
      And the caller's deadline passes before a slot is freed
      Then the check fails without calling the model
      And the breaker is not opened

  Rule: Callers see the same result shape as the Presidio evaluator

    @unit
    Scenario: A model answer is shaped as the Presidio evaluator's result
      Given the model found a phone number and an email address in the evaluated input and output
      When the evaluation runs
      Then the result is processed, failed, with a score of 2
      And its details name each finding as its typed marker, such as [PHONE_NUMBER], with its likelihood
      And its raw response carries the findings and the anonymized text
      And langevals is not called

    @unit
    Scenario: A PII evaluation's cost is what the PII model meter bills for it
      Given a paid organization, and an evaluation whose input and output are 45 characters
      When the evaluation runs
      Then its result carries a cost in USD of 45 characters at the PII model's rate per character
      And self-hosted its cost is 0, the price the meter records

    @unit
    Scenario: A PII charge the meter could not record is not reported as a cost
      Given the model answered, but the priced fact for the check could not be recorded
      When the evaluation result is made
      Then the result carries no cost

    @unit
    Scenario: A clean model answer passes with a score of zero
      Given the model found nothing in the evaluated text
      When the evaluation runs
      Then the result is processed, passed, with a score of zero and no details

    @unit
    Scenario: An empty input and output pass without a call
      Given an evaluation whose input and output are both empty
      When the evaluation runs
      Then the model is not asked and langevals is not called
      And the result is processed and passed with a score of zero

    @unit
    Scenario: A model answer still re-fails on values redacted at ingestion
      Given the model found nothing in a text that holds a PII marker written at ingestion
      When the evaluation runs
      Then the result fails, counting the marker

    @unit
    Scenario: A PII guardrail check runs on the model for a paid organization
      Given a Cloud organization on a paid plan
      When the gateway or the API runs a PII guardrail check
      Then the model answers the check and the call is billed

  Rule: A national ID proven by its check digit is found even when the model misses it

    The model may not know an Indian Aadhaar number, a Brazilian CPF or another country's
    national ID or tax number. The native recognizers default redaction runs find them by check
    digit, so a check that asks for them finds them too, and the guardrail blocks on them. All
    are on by default. Saved settings merge over the defaults, so a saved check that never named
    one gains it. A check saved before the CPF switch existed holds Aadhaar off as that time's
    default, not as a choice, so it reads as on.

    @unit
    Scenario: A check-digit-valid Aadhaar number and CPF the model missed are findings
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text holding a valid Aadhaar number and a valid CPF, asking for both
      Then each is a finding of score 1 at its place in the text
      And the anonymized text masks each with its entity

    @unit
    Scenario: A national ID the check did not ask for is not added
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text holding a valid CPF, asking only for email addresses
      Then the answer holds only the model's findings

    @unit
    Scenario: A check on default settings flags an Aadhaar number and a CPF
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text holding a valid Aadhaar number and a valid CPF with default settings
      Then the result fails, naming IN_AADHAAR and BR_CPF

    @unit
    Scenario: A check saved before the CPF switch existed finds Aadhaar numbers and CPFs
      Given a saved PII evaluator whose settings turn Aadhaar numbers off and say nothing of CPF
      When it checks a text holding a valid Aadhaar number and a valid CPF
      Then both are findings

    @unit
    Scenario: An API or guardrail call of a check saved before the CPF switch keeps Aadhaar on
      Given a saved PII evaluator whose settings turn Aadhaar numbers off and say nothing of CPF
      When the API or a guardrail runs it and its settings are parsed with their defaults
      Then Aadhaar numbers, CPFs and the national ID numbers are all asked for

    @integration
    Scenario: The evaluator editor opens a check saved before the CPF switch as it runs
      Given a saved PII evaluator whose settings turn Aadhaar numbers off and say nothing of CPF
      When it is opened in the evaluator editor
      Then the Aadhaar, CPF and national ID switches show on and the other switches it turned off show off

    @integration
    Scenario: Saving a check saved before the CPF switch stores the switches the editor showed
      Given a saved PII evaluator whose settings turn Aadhaar numbers off and say nothing of CPF
      When it is saved again from the evaluator editor
      Then the saved settings turn Aadhaar numbers and CPFs on

    @integration
    Scenario: The legacy check edit page opens a check saved before the CPF switch as it runs
      Given a saved PII check whose settings turn Aadhaar numbers off and say nothing of CPF
      When it is opened on the legacy check edit page
      Then the Aadhaar, CPF and national ID switches show on and the other switches it turned off show off

    @integration
    Scenario: The workflow studio opens a check saved before the CPF switch as it runs
      Given a saved PII evaluator, or an unsaved studio draft of one, whose settings turn Aadhaar numbers off and say nothing of CPF
      When it is opened in the workflow studio and saved
      Then the editor gets and the saved settings hold Aadhaar numbers and CPFs on

    @unit
    Scenario: A check saved with the CPF switch keeps its own Aadhaar choice
      Given a saved PII evaluator whose settings turn Aadhaar numbers off and CPF on
      When it checks a text holding a valid Aadhaar number and a valid CPF
      Then only the CPF is a finding

    @unit
    Scenario: A saved check finds national ID numbers it never named
      Given a saved PII evaluator whose settings name neither CPF nor any other national ID
      When it checks a text holding a valid Spanish DNI and a valid UK National Insurance number
      Then both are findings

    @unit
    Scenario: A saved check that turned one national ID off keeps it off
      Given a saved PII evaluator whose settings turn the Spanish DNI off
      When it checks a text holding a valid Spanish DNI and a valid UK National Insurance number
      Then only the National Insurance number is a finding

    @unit
    Scenario: The evaluator reports a national ID number the model missed
      Given a Cloud organization on a paid plan
      When the model misses a valid Spanish DNI in a text it rewrote
      Then the DNI is a finding of score 1
      And the rewritten text masks it with its entity

    @unit
    Scenario: A number that fails its check digit is not a national ID finding
      Given a Cloud organization on a paid plan
      When the PII evaluator checks a text holding an Aadhaar-shaped number with a wrong check digit
      Then the answer holds only the model's findings

    @unit
    Scenario: A number inside a longer grouped number is not a national ID finding
      Given a Cloud organization on a paid plan
      When the PII evaluator checks "Aadhaar 2345 6789 0124 5678"
      Then the answer adds no national ID finding

    @unit
    Scenario: A found number the model only partly covered is masked whole
      Given a Cloud organization on a paid plan
      When the model reports part of a valid CPF under another entity
      Then the CPF is added as a finding over the whole number
      And the anonymized text shows none of its digits

    @unit
    Scenario: Found numbers stay masked however the model rewrote the text
      Given a Cloud organization on a paid plan
      When the model's anonymized text writes two side-by-side CPFs or regroups an Aadhaar number
      Then each found number is masked in the anonymized text

  Rule: Every Presidio PII call that remains is logged at error and counted

    @unit
    Scenario: A redaction batch Presidio analyses logs an error line and counts the call
      Given a trace redaction batch the PII model did not clear
      When Presidio analyses it
      Then one error line with the event pii_presidio_called and the PII level is logged
      And the pii_presidio_calls counter goes up for that level

    @unit
    Scenario: Repeated Presidio calls log one line per level per minute
      Given Presidio analysed many batches of one level within a minute
      Then one error line is logged for that level, carrying how many batches it stands for
      And every batch is counted
