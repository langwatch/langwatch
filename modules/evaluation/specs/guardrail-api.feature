Feature: Any evaluation answers as a guardrail
  `POST /api/guardrails/{evaluator}/evaluate` and an evaluate call with `as_guardrail` gate a live
  request on one boolean. While a project has release_guardrails_block_unjudged on, the guardrail
  answers within its deadline and passes only content its evaluator judged (ADR-282). The flag is
  off by default, and every call then answers as before, with release_online_evaluations_editor on
  or off: see evaluate-door-failure-modes.feature. A check or a judge the server cannot run never
  passes, whatever the flag says (ADR-292).

  Background:
    Given a project with release_guardrails_block_unjudged on

  @integration
  Scenario: The new editor does not change what a guardrail answers
    Given a project with release_guardrails_block_unjudged off
    And an older check called by its type name, as a saved evaluator or as an online evaluation
    When a guardrail call leaves a text out, sends it blank or as null, or the check's judge fails or runs out of time
    Then the HTTP status, "passed" and the code are the same with release_online_evaluations_editor on as with it off
    And they are the same whether or not the upgrade moved the check to a judge

  @integration
  Scenario: The new editor does not move a guardrail's judge on an Azure model
    Given a judge or an older check on an Azure model, and a server with langevals
    When it runs as a guardrail over the API with release_guardrails_block_unjudged off, or on a virtual key
    Then langevals answers it with release_online_evaluations_editor on as with it off
    And it is judged the same on a server without the NLP service, which a judge in the app needs
    And a guardrail on a virtual key gives the same decision, whether it fails closed or open

  @integration
  Scenario: Only the blocking flag makes a guardrail that judged nothing block
    Given a guardrail that answers passed true or HTTP 400 without judging
    When release_guardrails_block_unjudged is turned on for the project
    Then the same call answers 200 with passed false and a code

  @integration
  Scenario: With the flag off a guardrail judges the conversation it is sent
    Given a project with release_guardrails_block_unjudged off and release_online_evaluations_editor on
    And a saved LLM judge whose prompt names {{conversation}}
    When a guardrail call sends "conversation" as a list of turns, as the guardrails drawer writes it
    Then the judge reads those turns and its verdict is in "passed"

  @integration
  Scenario: With the flag off a thread and top-level variables are not read
    Given a project with release_guardrails_block_unjudged off and release_online_evaluations_editor on
    When a guardrail call sends thread_id beside its data, or its variables as keys of the body
    Then no stored trace is read, and the call answers as with release_online_evaluations_editor off

  @integration
  Scenario: With the flag off an evaluation that reads stored traces is still refused by name
    Given a project with release_guardrails_block_unjudged off and release_online_evaluations_editor on
    When a guardrail call names a Deterministic, a topic clustering or a batch evaluation
    Then it answers 200 with passed false and code "engine_not_realtime"
    And one that is switched off answers skipped with passed true

  @integration
  Scenario: The variables are the keys of the body
    Given a saved code evaluator "refund-within-policy" that declares "reply" and "order"
    When a guardrail call posts {"reply": "...", "order": {...}} with no "data" key
    Then the evaluator runs on "reply" and "order" as sent
    And the answer carries its verdict in "passed"

  @integration
  Scenario: Variables under data keep working
    When a guardrail call posts the same variables under "data"
    Then the evaluator runs on the same data

  @integration
  Scenario: A judge reads a variable its prompt names
    Given an LLM judge whose prompt names {{order}}
    When a guardrail call sends "order" and "output"
    Then the judge is handed "order" beside its own fields

  @unit
  Scenario: A decision judges the variables sent beside its own fields
    Given a decision judge whose prompt names {{order}}
    When a guardrail run carries "order"
    Then the decision model reads the text of "order"

  @unit
  Scenario: A judge asked about an image still reads the named variables
    Given a guardrail call whose output is one image
    When the call sends a variable the judge's prompt names
    Then the judge is handed the variable beside the image, and the contexts as they were sent

  @unit
  Scenario: With the flag off a judge still reads the variables its prompt names
    Given a project with release_guardrails_block_unjudged off
    When a guardrail call sends a variable the judge's prompt names
    Then the judge reads the prompt with the variable filled in

  @unit
  Scenario: A judge whose prompt does not name the conversation still reads it
    Given an LLM judge whose prompt names no variable
    When a guardrail call sends a conversation, or the thread of one
    Then the conversation joins the judge's contexts

  @integration
  Scenario: A variable the evaluator reads and the call leaves out is refused by name
    Given an evaluator that reads "order"
    When a guardrail call does not send "order"
    Then it answers passed false with code "evaluator_missing_field" naming "order"
    And the evaluator is not run

  @integration
  Scenario: A judge or a PII check with nothing to read does not pass
    When a guardrail call sends no content to an LLM judge or to PII detection
    Then it answers passed false with code "evaluator_missing_field"

  @integration
  Scenario: An evaluator that requires no field does not pass with nothing to read
    Given a built-in evaluator whose fields are all optional
    When a guardrail call sends no variables, a misspelled one, blank text or only thread_id
    Then it answers passed false with code "evaluator_missing_field"
    And the evaluator is not run

  @integration
  Scenario: thread_id fills the conversation from stored traces
    Given an LLM judge whose prompt names {{conversation}}
    And a thread "th_41c9" with stored traces
    When a guardrail call sends thread_id "th_41c9"
    Then the judge reads the stored conversation, as the call's key may read it

  @integration
  Scenario: A conversation the caller sends wins over the stored one
    When a guardrail call sends both "conversation" and thread_id
    Then the judge reads the conversation that was sent and no stored trace is read

  @unit
  Scenario: A thread with no stored traces reads as an empty conversation
    Given a thread no trace carries yet
    When its conversation is read
    Then the transcript is empty and there are no turns

  @unit
  Scenario: An empty conversation on its own does not pass
    When a guardrail call sends an empty conversation, or a thread with none, and nothing else
    Then the conversation is named as the missing variable

  @unit
  Scenario: A variable named like a built-in property is still required
    Given an LLM judge whose prompt names {{constructor}}
    When a guardrail call leaves it out
    Then "constructor" is named as the missing variable

  @unit
  Scenario: The first message of a thread is judged
    Given an LLM judge whose prompt names {{conversation}}
    When a guardrail call sends the newest message and a thread with no stored traces
    Then the judge reads that there are no earlier messages

  @unit
  Scenario: A turn with no captured text reads its model span's messages
    Given a stored trace with no captured input or output and a model span with messages
    When its conversation is read
    Then the turn carries the user's message and the reply

  @unit
  Scenario: Turns are read oldest first with the key's own protections
    Given a thread with two stored traces
    When its conversation is read for an API key
    Then the traces are read with what that key may see
    And the turns are in the order they happened

  @unit
  Scenario: Tool calls the key may not see stay out of the conversation
    Given a project that hides tool calls from the API key
    And a thread whose stored turn holds the user's question and a tool result
    When the traces of that thread are read for that key
    Then the question is in what was read
    And the tool result is not

  @unit
  Scenario: A conversation with content the key may not see is not read for a judge
    Given a project that hides tool calls from the API key
    And a thread whose stored turn holds the user's question and a tool result
    When its conversation is read for that key
    Then the answer is that it is hidden, with no part of the thread

  @unit
  Scenario: A hidden tool step does not refuse an evaluator that reads only the turns
    Given a project that hides tool calls from the API key
    And a thread with a tool step, whose questions and answers the key may see
    When its conversation is read for an evaluator that takes only the turns
    Then it gets the turns
    And an evaluator that reads the transcript is answered that it is hidden

  @unit
  Scenario: A turn stored between the two reads is not taken for hidden content
    Given a project that hides tool calls from the API key
    And a thread with no tool call
    When a new turn is stored while its conversation is read for that key
    Then it gets the turns

  @unit
  Scenario: A key that may not see tool calls still reads a thread without any
    Given a project that hides tool calls from the API key
    When it reads the conversation of a thread with no tool call
    Then it gets the turns

  @integration
  Scenario: A guardrail does not judge a conversation its key cannot read in full
    Given a thread with content hidden from the API key
    When a guardrail call sends its thread_id
    Then it answers passed false with code "evaluator_skipped" and says why
    And the evaluator is not run

  @integration
  Scenario: Reading a stored conversation asks for traces:view
    Given an API key without traces:view
    When a guardrail call sends thread_id to an evaluator that reads the conversation
    Then it answers passed false with code "permission_denied" and no evaluator runs

  @integration
  Scenario: A thread_id that is not read asks for no permission
    Given an API key without traces:view
    When a call sends thread_id with the flag off, beside its own conversation, or to an evaluator that reads none
    Then the evaluator runs as it would without thread_id

  @integration
  Scenario: A thread_id that is not a conversation id does not pass
    When a guardrail call sends a number or blank text as thread_id
    Then it answers passed false with code "validation_error"

  @integration
  Scenario: A saved evaluator and its label are addressed in the path
    When a guardrail call posts to "/api/guardrails/evaluators/refund-policy:production/evaluate"
    Then the version the label "production" points at runs

  @integration
  Scenario: A Deterministic evaluation is refused as a guardrail
    Given an evaluation whose engine is Deterministic
    When a guardrail call names it
    Then it answers passed false with code "engine_not_realtime" and what to use instead

  @integration
  Scenario: A batch evaluation is refused as a guardrail
    Given an online evaluation that judges a whole window of traces
    When a guardrail call names it
    Then it answers passed false with code "engine_not_realtime"

  @integration
  Scenario: A Deterministic evaluation is refused by name on the evaluate door too
    When an evaluate call that is not a guardrail names a Deterministic or a batch evaluation
    Then it answers 422 with code "engine_not_realtime"

  @integration
  Scenario: A guardrail whose evaluator failed does not pass
    Given an evaluator that answers an error, throws, or skips
    When a guardrail call runs it
    Then it answers 200 with passed false, a code and the reason

  @integration
  Scenario: A guardrail whose evaluator gave no verdict does not pass
    Given an evaluator that answers no pass, fail, score or label
    When a guardrail call runs it
    Then it answers passed false with code "evaluator_no_verdict"
    And with the flag off it answers passed true as before

  @integration
  Scenario: A guardrail on a category evaluator without failing categories passes
    Given an evaluator that answers only a category, a saved sentiment check included
    And no category is set to fail
    When a guardrail call runs it
    Then it answers passed true with the category as its label
    But with failing categories set it answers passed false for each of those

  @integration
  Scenario: A guardrail whose evaluator answered only a score passes
    When a guardrail call runs an evaluator that answers a score and no pass or fail
    Then it answers passed true with the score

  @integration
  Scenario: A guardrail that names no evaluator does not pass
    When a guardrail call names an evaluator that does not exist
    Then it answers 200 with passed false and code "evaluator_not_found"

  @integration
  Scenario: A guardrail answers by its deadline
    Given an evaluator that is still working after 28 seconds and ignores its abort
    When 28 seconds pass
    Then the guardrail answers passed false with code "evaluator_timeout"
    And the timeout is recorded and the evaluator is not run again

  @integration
  Scenario: A guardrail stuck before its evaluator answers by its deadline
    Given an evaluator address that takes longer than 30 seconds to resolve
    When 30 seconds pass
    Then the guardrail answers passed false with code "evaluator_timeout"

  @integration
  Scenario: A flag read that stalls reads as off
    Given a flag store that does not answer
    When 2 seconds pass
    Then the guardrail runs as it does with the flag off

  @integration
  Scenario: A verdict that cannot be recorded is still answered
    Given an evaluator that passes the content
    And a pipeline that refuses its record
    When a guardrail call runs it
    Then it answers passed true
    And the record is tried again without running the evaluator again

  @integration
  Scenario: A cost that cannot be written does not change the verdict
    Given an evaluator that passes the content at a cost
    When a guardrail call runs it and the cost write is refused or takes too long
    Then it answers passed true
    And the verdict is recorded once the cost write settles

  @integration
  Scenario: A cost that is never written does not lose the verdict
    Given an evaluator that passes the content at a cost
    And a cost write that never settles
    When 10 seconds pass after a guardrail call runs it
    Then the verdict is recorded without a cost

  @integration
  Scenario: A guardrail cut by a deploy can be sent again and does not pass
    Given a guardrail call whose request is cut while its evaluator runs
    When the evaluator stops
    Then it answers a retryable 499 with passed false

  @integration
  Scenario: A guardrail that is switched off lets requests through
    Given an online evaluation that is switched off, a batch one included
    When a guardrail call names it
    Then it answers skipped with passed true

  @unit
  Scenario: The Python SDK sends the thread of a guardrail call
    When the Python SDK runs a guardrail with thread_id "th_1"
    Then the request carries thread_id "th_1"
    And a call without one sends no thread_id

  @unit
  Scenario: The Python SDK keeps an answer that did not pass
    Given the evaluate API answers a server error with passed false
    When the Python SDK runs a guardrail
    Then the result has the error status and passed is false
    And it stays false when the retries after it cannot connect

  @unit
  Scenario: The Python SDK does not pass a thread the key may not read
    Given an API key without traces:view
    When the Python SDK runs a guardrail with a thread_id
    Then the result has the error status and passed is false

  @unit
  Scenario: The TypeScript SDK sends the thread of a guardrail call
    When the TypeScript SDK runs a guardrail with threadId "th_1"
    Then the request carries thread_id "th_1"

  @integration
  Scenario: With the flag off a failed guardrail passes as before
    Given a project with release_guardrails_block_unjudged off
    When a guardrail whose evaluator errors is called
    Then it answers passed true

  @integration
  Scenario: A code or workflow evaluator guardrail that got no free slot does not pass
    Given a code or workflow evaluator whose code never started, as too many code runs were in progress
    When a guardrail call runs it, with release_guardrails_block_unjudged on or off
    Then it answers 200 with passed false and says to try again

  # The engine makes a run wait for a free slot for half of this time at most,
  # so the busy answer comes before the guardrail's own timeout.
  @integration
  Scenario: A guardrail names its own time limit to the engine
    Given a guardrail with a code or workflow evaluator
    When it is called over the evaluate API or by the gateway
    Then the evaluator is told what is left of the 28 seconds, or the gateway's own limit
