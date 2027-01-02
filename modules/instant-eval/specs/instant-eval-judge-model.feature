Feature: Instant Evals answers an LLM-as-a-judge evaluator as its model

  As a customer with an LLM judge on a monitor, guardrail, experiment or evaluation
  I want to pick Instant Evals as the judge's model
  So that the judge runs without my own provider key and is billed per trace judged

  Issue: tasks#915, wave 1. ADR-174.

  The shape:
  - The evaluation module turns the judge's settings into one classifier question, and maps
    the verdict back to the result shape the judge returns today.
  - The Instant Evals judge, a small shared module, answers one judge call: check the budget,
    classify, record one spend row priced for the customer. The meter, the pricing rule and the
    $1 check already exist and are reused. The spend row lands in the ledger the meter reads.
  - The judge runs on LangWatch cloud only, with LangWatch's key.
  - A judge call from an organization the meter does not bill may spend one dollar in total.
    Each call holds its worst-case price against what is left before anything is sent, in the
    store the runs' holds use, so calls in flight together never run it past (revised 2026-12-14).
    A charge holds until the spend row that counts it releases it (revised 2026-12-15).
    Instant Evals runs and judged queries keep today's free-plan rule in wave 1.

  Rule: A judge with Instant Evals as its model is answered by Instant Evals

    @unit
    Scenario: A boolean judge on Instant Evals is classified, not sent to the evaluator service
      Given a boolean judge whose model is Instant Evals
      When a trace is evaluated
      Then Instant Evals answers it once
      And the evaluator service is not called
      And no model provider is looked up

    @unit
    Scenario: A judge on any other model is unchanged
      Given a boolean judge whose model is a provider model
      When a trace is evaluated
      Then the evaluator service answers it as today
      And Instant Evals is not called

    @unit
    Scenario: A queued evaluation passes its retry key to the judge call
      Given a boolean judge on Instant Evals run from a queued evaluation command
      When the trace is evaluated
      Then the judge call carries the command's retry key

  Rule: The question keeps what the judge's prompt points at

    @unit
    Scenario: Input, output and contexts are labelled sections
      Given a judge mapped to an input, an output and two contexts
      When its question is built
      Then the text holds an input section, an output section and a contexts section

    @unit
    Scenario: A long input does not push out the output
      Given an input far longer than the question leaves room for, and a short output
      When its question is built
      Then the text fits the room the question leaves
      And the output section is kept whole

    @unit
    Scenario: An output longer than the whole room is cut keeping both ends
      Given an output far longer than the question leaves room for
      When its question is built
      Then the text fits the room the question leaves
      And the output section keeps its first and its last lines

  Rule: The result keeps today's shape and scale

    @unit
    Scenario: A boolean question asks whether the instructions call for true
      Given a boolean judge whose prompt says "return false if it mentions a competitor"
      When its question is built
      Then the question carries the prompt as it was written
      And its two criteria are "the instructions call for true" and "the instructions call for false"

    @unit
    Scenario: A fail-condition prompt keeps its polarity
      Given a boolean judge whose prompt says "return false if it mentions a competitor"
      And the classifier finds the instructions call for false
      When the result is mapped
      Then the judge does not pass
      And its score is 0

    @unit
    Scenario: A boolean judge passes when true is the likely answer
      Given the classifier gives true a probability of 0.82
      When the result is mapped
      Then the judge passes with score 1
      And its details read "Instant Evals: true, 82% confident"

    @unit
    Scenario: A judgement read from a shortened input says so, and its verdict is unchanged
      Given the classifier gives true a probability of 0.82 from a text it was given cut
      When the result is mapped
      Then the judge passes with score 1, as it does for a whole text
      And its details say the input was shortened, from about so many tokens to so many
      And its raw response carries the size before and after, as original_tokens and fitted_tokens

    @unit
    Scenario: An evaluator call whose mapped text is cut before it reaches the judge says so
      Given a boolean judge on LangWatch Evals (preview) whose mapped input is far longer than the judge can read
      When the evaluation is run
      Then the judge is sent the input cut to fit, keeping both ends
      And the result's details say the input was shortened, from about so many tokens to so many
      And its raw response carries the size before and after, as original_tokens and fitted_tokens
      And a call whose mapped text fits whole carries no such notice

    @unit
    Scenario Outline: A score judge returns on its own range
      Given a score judge with range <min> to <max>
      When the classifier answers at the top of the scale it was asked
      Then the score is <max>

      Examples:
        | min | max |
        | 0   | 1   |
        | 1   | 5   |
        | 0   | 100 |

    @unit
    Scenario: A whole-number range of at most ten levels is asked directly
      Given a score judge with range 1 to 5
      When its question is built
      Then the question asks the levels 1 to 5

    @unit
    Scenario: Any other range is asked on 1 to 10
      Given a score judge with range 0 to 100
      When its question is built
      Then the question asks the levels 1 to 10

    @unit
    Scenario Outline: A range wider than ten levels, other than 0 to 1, returns whole numbers
      Given a score judge with range 0 to 10
      When the classifier answers <answer> on the levels 1 to 10
      Then the score is <score>

      Examples:
        | answer | score |
        | 2      | 1     |
        | 8      | 8     |

    @unit
    Scenario: A 0 to 1 range is a fraction and is not rounded
      Given a score judge with range 0 to 1
      When the classifier answers 5.5 on the levels 1 to 10
      Then the score is 0.5

    @unit
    Scenario: A score judge saved before the range setting reads as 0 to 1
      Given a score judge with no range in its settings
      When the classifier answers at the top of the scale it was asked
      Then the score is mapped onto 0 to 1
      And the score is 1

    @unit
    Scenario: A category judge returns the most likely category
      Given a category judge with categories "refund" and "complaint"
      And the classifier gives "refund" the highest probability
      When the result is mapped
      Then the label is "refund"
      And passed is not set

    @unit
    Scenario: The score judge's settings carry an optional range
      Given the generated settings of the score judge
      Then they hold an optional min and an optional max
      And neither has a default

  Rule: Every skip and refusal has a status

    @unit
    Scenario Outline: A classifier skip maps to a result status
      Given the classifier skips with <reason>
      When the result is mapped
      Then the result status is <status>
      And its details name <reason>

      Examples:
        | reason                     | status  |
        | classifier_input_too_large | skipped |
        | classifier_not_configured  | error   |
        | classifier_rate_limited    | error   |
        | classifier_failed          | error   |

    @unit
    Scenario: A judge with no content to judge is skipped
      Given a judge whose mapped input, output and contexts are empty
      When a trace is evaluated
      Then the result is skipped
      And Instant Evals is not called

    @unit
    Scenario: A decision judge reads the conversation its prompt names
      Given a conversation-level decision judge whose prompt reads "Read {{conversation}}."
      And the statement selects the conversation's transcript as conversation
      When the conversation is evaluated
      Then Instant Evals is asked about the transcript as a section named Conversation
      And the question points at "the conversation below" instead of the raw braces

    @unit
    Scenario: A decision judge never skips a conversation that has text
      Given a conversation-level decision judge of any result type
      And its prompt may or may not name the conversation
      When a conversation whose transcript has text is evaluated
      Then Instant Evals is asked about the transcript
      And the result is never skipped as nothing to judge

    @unit
    Scenario: A decision judge whose named variable is empty is skipped
      Given a decision judge whose prompt reads "Read {{conversation}}."
      And the conversation's transcript came back blank
      When the conversation is evaluated
      Then the result is skipped as nothing to judge

    @unit
    Scenario: A decision judge reads the other fields its prompt names
      Given a decision judge whose prompt reads "Does {{output}} follow {{policy}}?"
      When it is called over the evaluate API or as a guardrail with a policy, the editor flag on or off
      Then Instant Evals is asked about the policy as a section named Policy
      And the question points at "the policy below" instead of the raw braces

    @unit
    Scenario: A decision judge is asked the same when a call has no other field for its prompt
      Given a decision judge whose prompt names no other field, or names one the call does not send
      When it is called over the evaluate API or as a guardrail, the editor flag on or off
      Then a name the call does not send stays as it is written in the question
      And a field the prompt does not name is not sent

    @unit
    Scenario: A decision judge reads the variables an online evaluation selects
      Given a decision judge whose prompt names a selected variable
      When a trace or a conversation is evaluated, tested in the editor or evaluated again from storage
      Then Instant Evals is asked about the variable as a section of its own
      And extra questions, examples and images are sent as they are for its own fields

    @unit
    Scenario: A field that was given empty reads as empty in a decision judge's question
      Given a decision judge whose prompt names a field beside the output
      When the field is given as empty text or null
      Then the question holds no braces for it, as an LLM judge reads it

    @unit
    Scenario Outline: A refused judge is an error with the reason
      Given <refusal>
      When a trace is evaluated by a judge on Instant Evals
      Then the result status is error
      And its details name the <code> code
      And the refusal is returned as a result, not thrown

      Examples:
        | refusal                                                 | code                  |
        | an organization whose free budget is spent              | free budget exhausted |
        | a project the Instant Evals judge has not learned yet   | project unknown       |

    @unit
    Scenario Outline: The refusal's error code is kept in the reported result
      Given a judge result that is an error with the <code> code
      When the evaluation's outcome is reported
      Then the reported error text names the <code> code

      Examples:
        | code            |
        | project unknown |

    @unit
    Scenario: A free budget refusal is reported as its own cause with the way to upgrade
      Given a judge result that is an error with the free budget exhausted code
      When the evaluation's outcome is reported
      Then the reported error says the free Instant Evals budget is used up and how to upgrade
      And it is filed under evaluator_free_evals_used_up

    @integration
    Scenario: A refused monitor evaluation is stored as an error naming its cause
      Given a monitor whose judge is on Instant Evals
      And an organization whose free budget is spent
      When the monitor evaluates a trace
      Then the stored evaluation is an error
      And its error is filed under evaluator_free_evals_used_up

    @unit
    Scenario: Off LangWatch cloud a judge call is not configured
      Given an install that is not LangWatch cloud
      And a classifier key is set
      When a judge call arrives
      Then it is answered as classifier not configured
      And the classifier is not called

    @unit
    Scenario: The not configured copy never asks for a key of one's own
      Given the copy shown when Instant Evals is not configured
      Then the error tip, the error message and the error copy the customer reads each never mention adding or setting a key
      And none of them names JEV_API_KEY

    @unit
    Scenario: A guardrail check on the stream chunk direction is skipped
      Given a judge on Instant Evals
      When a guardrail check evaluates it on the stream chunk direction
      Then the result is skipped with the reason in its details
      And Instant Evals is not called

    @unit
    Scenario: A guardrail passes its direction to the evaluation
      Given a guardrail check from the gateway
      When it is turned into an evaluation
      Then the evaluation carries the check's direction

    @integration
    Scenario: A stream chunk sent through the gateway's guardrail check never reaches the classifier
      Given a fail-closed guardrail whose judge is on Instant Evals
      When the gateway's guardrail service checks a chunk of a streamed reply through the evaluation's guardrail check
      Then the evaluation result is skipped
      And the chunk is allowed
      And the classifier is never called

    @unit
    Scenario Outline: A guardrail check on the request or response direction is judged
      Given a judge on Instant Evals
      When a guardrail check evaluates it on the <direction> direction
      Then Instant Evals answers it once

      Examples:
        | direction |
        | request   |
        | response  |

  Rule: One judge call is one spend row, once

    @unit
    Scenario: A judge call records one spend row priced for the customer
      Given a judge call that classified five hundred input tokens
      When it finishes
      Then one spend row is recorded with the customer price
      And the call answers that price beside the verdict

    @unit
    Scenario: The result's cost is the customer price
      Given a judge call answered with a price
      When the result is mapped
      Then the result's cost is that price in USD

    @unit @regression
    Scenario: A judge call billed before it skipped keeps that price as the evaluation's cost
      Given a routed judge call whose first leg was paid and whose next leg failed
      When the result is mapped
      Then the result is an error or a skip that still carries the billed price in USD
      And the evaluation and the guardrail check each write a cost row with that price

    @unit
    Scenario: A judge call that used no tokens records nothing
      Given a judge call the classifier skipped
      When it finishes
      Then no spend row is recorded

    @unit
    Scenario: The same retry key gives the same spend id
      Given two judge calls with no route and the same retry key
      When each records its spend
      Then both spend rows carry the same request id

    @unit
    Scenario: A redelivered evaluation is billed once
      Given an evaluation command whose judge call carried no route and succeeded
      And recording its outcome failed once
      When the command is delivered again
      Then the ledger holds one spend row for it

    @unit
    Scenario: A routed page that was judged and then failed bills what it spent beside the run
      Given a routed run's page whose providers charged for some of its judgements
      When the page fails, because it lost too many judgements, could not be written, or its judging threw after paid sends
      Then what it spent is recorded under an id of its own that names the run
      And the run's own spend, which counts only pages that were kept, is unchanged

    @unit
    Scenario: A judged query that fails after paid sends is charged for them
      Given a routed judged query whose every text failed after some of its sends were paid for
      When the query fails
      Then what those sends cost is recorded as the query's spend
      And a query that failed before anything was paid records none

    @unit
    Scenario: A send given up on while judging a run or a query is billed beside it
      Given a run's page or a judged query with a send that passed its time limit or was stopped
      When the provider's answer lands later with its usage
      Then that send is recorded as a spend of its own, beside the run's or the query's

    @unit
    Scenario: A judge call with no retry key gets a fresh spend id
      Given two judge calls with no retry key
      When each records its spend
      Then the two spend rows carry different request ids

    @unit
    Scenario: A guardrail check carries no retry key
      Given a guardrail whose judge is on Instant Evals
      When the gateway checks a request
      Then the judge call carries no retry key

    @unit
    Scenario: A judge call cancelled after the classifier answered still records its spend
      Given a judge call whose caller cancels after the classifier answered
      When it finishes
      Then one spend row is recorded

    @unit @regression
    Scenario: A judge call whose spend append fails once is recorded on retry, once
      Given a judge call the classifier answered
      And appending its priced fact fails once
      When it finishes
      Then the fact is appended again under the same request id
      And the call answers its verdict and price

    @unit @regression
    Scenario: A judge call whose spend cannot be recorded fails, never reporting a cost
      Given a judge call whose every spend append is refused before the queue stores it
      And the outbox was never sent the fact, because its pipeline is not connected
      When the judge answers
      Then the append is tried three times under one request id, each within 500 ms
      And the call fails with instant_eval_spend_not_recorded, which a queued evaluation retries
      And the fact that could not be recorded is logged whole, with its request id

    @unit @regression
    Scenario: A judge call whose outbox write is rejected keeps its verdict, since the row may be stored
      Given a judge call whose every spend append is refused before the queue stores it
      And the outbox write is rejected after it may have reached the database
      When the judge answers
      Then the verdict and its price are returned, since the worker bills a row that was stored
      And the call is not failed, so a caller's retry cannot charge it a second time
      And the unconfirmed fact is logged whole, with its request id

    @unit @regression
    Scenario: A judge call whose spend append may have landed keeps its verdict, charged once
      Given a judge call whose every spend append fails after the queue may have stored it
      And the outbox does not keep the fact, or does not answer in time
      When the judge answers
      Then the verdict and its price are returned, since the row can still land under its request id
      And the call is not failed, so a caller's retry cannot charge it a second time
      And the unconfirmed price is logged with its request id

    @unit @regression
    Scenario: A judge call's priced fact that cannot be appended lands once the queue is back
      Given the queue refuses every append of a judge call's priced fact for hours
      When the judge answers
      Then the verdict is returned and the fact is kept in the outbox under its request id
      And the worker sends it again with a growing wait while the queue stays down
      And once the queue is back the call is charged exactly once

    @unit @regression
    Scenario: A judge call's priced fact the worker can never send ends dead, after waits that grow
      Given the queue refuses every append of a judge call's priced fact, and the call kept it
      When the worker sends it on the provider-usage schedule
      Then each attempt is one send, and the wait before the next attempt grows
      And after 21 attempts the fact is dead in the outbox, not recorded and not deleted

    @unit @regression
    Scenario: A run's or judged query's spend that cannot be appended lands once the queue is back
      Given a run or a judged query whose spend append the queue refuses
      When its spend is recorded
      Then the fact is kept in the outbox under its own request id
      And once the queue is back it is recorded once

    @unit
    Scenario: A run's or judged query's spend neither store takes is logged whole
      Given a run or a judged query whose spend append the queue refuses
      And the outbox refuses to keep the fact too
      When its spend is recorded
      Then the whole fact and both errors are logged at error, so it can be recorded by hand
      And the append's own error is thrown, so a run's finish retries under the same request id

    @unit @regression
    Scenario: A judge call's priced fact that lands late and is sent again is charged once
      Given every append of a judge call's fact outlasts its deadline, so the fact is kept in the outbox
      And those appends then reach the queue and the call is charged
      When the worker sends the kept fact too
      Then one fact is stored and the charge does not change

    @unit
    Scenario: The daily prune clears the judge's recorded facts from the outbox and keeps the failed ones
      Given one kept fact that was recorded and one that ended dead, both over two days old
      When the daily prune runs
      Then the recorded one's row is deleted
      And the dead one stays for an operator to send again

    @unit
    Scenario: A guardrail check writes one cost row
      Given a guardrail whose judge is on Instant Evals
      When the gateway checks a request
      Then one guardrail cost row is written with the customer price

    @unit
    Scenario: A too-large text retried smaller is billed for the attempt that answered
      Given a text the classifier refuses as too large once and answers when cut
      When it is classified
      Then the judgement carries the input tokens of the answered attempt alone

    @unit
    Scenario: The trace search bar stays unmetered
      Given a sentence routed by the trace search bar
      When it is classified
      Then no spend row is recorded

  Rule: Only usage-billed organizations judge past one dollar

    @unit
    Scenario: A free organization past one dollar is refused before classifying
      Given a free organization that has spent one dollar
      When a judge call arrives
      Then it is refused with the free budget exhausted error
      And the classifier is not called

    @unit
    Scenario: A paid organization on tiered pricing is capped at one dollar
      Given a paid organization the meter does not bill
      And it has spent one dollar
      When a judge call arrives
      Then it is refused with the free budget exhausted error

    @unit
    Scenario: A usage-billed organization is not capped
      Given an organization the meter bills
      And it has spent one dollar
      When a judge call arrives
      Then it is classified

    @unit
    Scenario: A project the judge does not know yet is refused, never judged free
      Given a LangWatch cloud install
      And a project the Instant Evals judge has not learned
      When a judge call arrives
      Then it is refused with the project unknown error, returned rather than thrown
      And the classifier is not called
      And no priced event is appended

    @integration
    Scenario: A run's and a judged query's spend reach the judge's total
      Given a free organization
      When a run records $0.50 and a judged query records $0.25 through the Instant Evals judge
      Then the judge's spend for it is $0.75

    # Runs no longer read the ledger for the free budget; they read the judge's spend total
    # (instant-eval-billing.feature, "The spend is the judge's spend total for the organization").
    @integration
    Scenario: Judge spend reaches the ledger once per call
      Given a free organization whose judge calls were priced at $1.00 in total
      And the gateway wrote their spend rows from the judge's priced events, one of them twice
      When the ledger is read
      Then the ledger rows carry the Instant Evals request type under the judged project
      And its Instant Evals total is $1.00, each call counted once

    @unit
    Scenario Outline: Runs and judged queries record spend under the organization Instant Evals resolves
      Given a project the Instant Evals judge has not learned, in an organization Instant Evals resolves
      When an Instant Evals <work> records its spend through the judge
      Then the record carries that organization
      And the judge is never asked to look up the project

      Examples:
        | work         |
        | run          |
        | judged query |

    @unit
    Scenario: A judge call that crosses one dollar is recorded in full
      Given a free organization that has spent $0.99
      When a judge call priced $0.05 is classified
      Then one spend row of $0.05 is recorded

    @unit
    Scenario: A free organization's judge call holds its worst case before anything is sent
      Given a free organization with room left in its dollar
      When a judge call arrives, with a route or without
      Then its worst-case price is held against what is left, beside every other live hold of the organization, before any model is called
      And a routed call holds each send's worst case before that send goes out
      And a send that cost less than its worst case gives the difference back at once
      And a verdict one send gave is kept when another send could not be held
      And a send whose caller stopped while its hold was being taken is not sent and gives the hold back
      And once answered, the hold is set to the price the call was charged, before its priced fact is sent

    @unit
    Scenario: A burst of judge calls never takes a free organization past one dollar
      Given a free organization with room for three calls' worst cases
      When twenty judge calls arrive together, Instant or Evals
      Then three are answered and seventeen are refused with the free budget exhausted error
      And a refused call sends nothing to any model
      And the organization's spend stays within one dollar

    @unit
    Scenario: A judge call that fails or bills nothing releases its hold
      Given a free organization's judge call that holds its worst case
      When the call throws, or is skipped and billed nothing
      Then its hold is released, so the next call fits again
      And a call stopped after paid legs lowers its hold to what those legs were charged

    @unit
    Scenario: A judge call still out keeps its hold alive
      Given a free organization's judge call whose classifier retries or waits for its rate
      When the call is still out after several minutes
      Then it renews its hold well inside the hold's lifetime, without checking the room again
      And it stops renewing once the call ends

    @unit
    Scenario: A charged call's hold stands until its spend row counts the charge
      Given a free organization's judge call that was charged
      When the call ends
      Then its hold stands for the whole charge, even one billed past the room it had
      And a charge past what the call held is logged at error, naming both
      And the spend row that counts the charge releases it, however late that row lands
      And nothing the call does after it ends puts the hold back
      And only a charge whose spend row never lands lets the hold lapse, after a day

    # Runs and judged queries read the judge's spend total, not the gateway ledger: the judge's row
    # lands first and releases the hold, so the ledger would miss the charge between (ADR-174 d8).
    @unit
    Scenario: The judge answers its spend total to the runs' free budget
      Given a free organization whose judge call's spend row has landed
      When Instant Evals asks the judge for the organization's spend total
      Then the total counts that row at once, in integer nano USD

    @unit
    Scenario: A spend row that lands while a call is out counts in the call's next send
      Given a free organization's judge call admitted before another call's spend row landed
      When that row lands, releasing the hold that stood for it, and the call holds its next send
      Then the landed charge counts against the call's room, though the spend it read did not have it
      And a call admitted after the row counts it once, in the spend it read

    @unit
    Scenario: A run's hold stands until the judge's spend row counts the run
      Given a free organization's run or judged query whose spend was recorded through the judge
      When the judge's spend row for it lands
      Then the hold the record names is released then, and not before

    @unit
    Scenario: A scenario judgement holds each send's worst case before it goes out
      Given a free organization's scenario judgement, from a scenario run or the judge preview chat
      When its decision sends, its shared verdict call or its turn decision go out
      Then each holds its worst case first, beside every other live hold of the organization
      And a send that does not fit is not sent, and a judgement that could send nothing is refused with the free budget exhausted error
      And a judgement whose paid sends gave no verdict is not refused: it answers unavailable and its charge stands as its hold
      And the judgement's charge stands as its hold until its spend row lands

    @unit
    Scenario: A judge call's hold lapses when its process dies
      Given a judge call that holds its worst case and whose process dies
      When the hold's lifetime has passed
      Then the hold is gone and a later call fits again

    @unit
    Scenario: A usage-billed organization or an own decision model takes no hold
      Given an organization the meter bills, or a call answered by the organization's own decision model
      When the call is judged
      Then the hold store is never read or written

    @unit
    Scenario: A hold store that cannot be reached refuses a free organization's call
      Given a free organization and a hold store that cannot be reached
      When a judge call arrives
      Then no model is called, nothing is charged, and the call fails as not answered
      And a store that does not answer is waited on for a few seconds at most, and a verdict an earlier send gave is kept

    @integration
    Scenario: A posted total the store lost refuses the calls admitted before the loss
      Given a free organization's judge call admitted against the posted total, before or after any spend row landed
      When the store loses that total, and later rows or readings start it again
      Then the call's next send is not sent and the call fails as not answered, never as a spent budget
      And a call admitted after the loss counts only what was posted since its own reading

    @integration
    Scenario: Judge calls and runs share one hold store on a real Redis
      Given a real Redis and a free organization whose run already holds part of the room
      When twenty judge call holds are asked for at once
      Then only as many are held as fit beside the run's hold
      And a released or lapsed hold makes room again
      And a landed spend row releases its hold and counts in every call admitted before it

    @unit
    Scenario: A paid organization refused by the free budget is not told to upgrade
      Given a paid organization the meter does not bill that has spent one dollar
      When a judge call arrives
      Then it is refused with the free budget exhausted error
      And its message does not ask it to upgrade to a paid plan

    @unit
    Scenario: A paid organization on tiered pricing keeps today's run rules in wave 1
      Given a paid organization the meter does not bill that has spent one dollar on Instant Evals
      And the judge holds no billing row for it
      When it starts a run
      Then the run is accepted
      And the judge's usage billing copy is never read

  Rule: Billing says which organizations the meter bills

    @unit
    Scenario Outline: The meter's own rule answers whether an organization is usage billed
      Given an organization <state>
      When billing is asked whether the meter bills it
      Then the answer is <billed>

      Examples:
        | state                                                       | billed |
        | on usage pricing with a Stripe customer and a subscription  | yes    |
        | on usage pricing with no subscription                       | no     |
        | on usage pricing with no Stripe customer                    | no     |
        | on tiered pricing                                           | no     |
        | marked self-hosted with a connected billing account         | yes    |
        | that does not exist                                         | no     |

  Rule: Catch-up jobs fill the judge's copies right after the rollout

    @integration
    Scenario: The project catch-up records every existing project's created fact
      Given projects created before the judge existed
      And a project whose created fact failed to write
      When the project:record-created-facts step runs twice
      Then the judge knows each project's organization
      And each project appears once

    @unit
    Scenario: A failed project created fact logs the catch-up that recovers it
      Given recording a new project's created fact fails
      When the failure is logged
      Then the log names the project:record-created-facts step to retry in Ops

    @integration
    Scenario: The usage-billing catch-up gives every organization's answer
      Given an organization the meter bills today
      And an organization the meter does not bill
      When the usage-billing catch-up runs twice
      Then the judge reads the first as usage billed and the second as not
      And the judge holds one billing row for each

    @integration
    Scenario: A billing change after the catch-up is kept
      Given the usage-billing catch-up marked an organization usage billed
      When billing later reports it is no longer usage billed
      Then the judge reads it as not usage billed

    @integration
    Scenario Outline: A catch-up read before a billing change never overrides it
      Given billing stopped billing an organization and stamped that fact after saving it
      And the usage-billing catch-up read billing <read> that change
      When the judge folds both facts, <order>
      Then the judge reads it as not usage billed

      Examples:
        | read   | order               |
        | before | real fact first     |
        | before | catch-up fact first |
        | after  | real fact first     |
        | after  | catch-up fact first |

    @integration
    Scenario: A re-run usage-billing catch-up fixes a change the judge missed
      Given the judge reads an organization as usage billed from a real billing fact
      And billing stopped billing it while the judge's subscriber was not running
      When the usage-billing catch-up runs again
      Then the judge reads it as not usage billed

    @integration
    Scenario: The spend catch-up copies every ledger row once
      Given an organization with $0.40 of Instant Evals spend in the gateway ledger over two requests
      When the spend catch-up runs twice
      Then the judge's spend for it is $0.40
      And the judge holds one spend row for each request

    @integration
    Scenario: A re-run spend catch-up copies the spend old pods wrote during a rollback
      Given the judge holds $0.40 of spend for an organization
      And old pods wrote $0.20 more to the gateway ledger only, during a rollback
      When the spend catch-up runs again
      Then the judge's spend for it is $0.60

    @integration
    Scenario Outline: A request in both the ledger and the judge is counted once
      Given the gateway ledger holds a $0.10 Instant Evals request
      And the judge's priced event for the same request is folded <when> the spend catch-up runs
      Then the judge's spend for it is $0.10
      And the judge holds one spend row for that request

      Examples:
        | when   |
        | before |
        | after  |

    @integration
    Scenario: Two priced events for one request add one row
      Given the judge recorded a $0.10 priced event for a request
      When a second priced event with a new event id carries the same request id
      And the judge's spend is rebuilt from its events
      Then the judge's spend from that request is $0.10, both live and after the rebuild

    @unit
    Scenario: A retried run records its spend under the same request
      Given an Instant Evals run whose finish failed after recording its spend
      When the finish is retried, under another finish reason or on another pod
      Then the spend it records again carries the same request id as the first attempt

  Rule: The spend catch-up runs as an upgrade step after the usage-billing catch-up

    @integration
    Scenario: The spend catch-up is a background step that waits for old writers to go
      When instant-eval's upgrade steps are listed
      Then instant-eval:copy-judge-spend is a background data step
      And it runs only once no older image serves

    @unit
    Scenario: The spend catch-up step resumes after the last page of organizations it saved
      Given the spend catch-up step saved a checkpoint after a page of organizations
      When the step runs again
      Then it copies only the organizations after the saved one

    @unit
    Scenario: A dry run of the spend catch-up step copies nothing and saves no checkpoint
      When the spend catch-up step runs as a dry run
      Then the judge holds no new spend row
      And no checkpoint is saved

    @integration
    Scenario: The usage-billing catch-up step is declared before the spend catch-up step
      When the worker's installed modules list their upgrade steps
      Then billing:record-usage-billing-catch-up comes before instant-eval:copy-judge-spend

    @integration
    Scenario: No module task runs a catch-up step's code
      When the tasks process lists the tasks its installed modules declare
      Then none of them runs the usage-billing or the spend catch-up

  Rule: The picker offers Instant Evals only when the server releases the project

    # "Instant Evals" in the picker is LangWatch's hosted model, saved as langwatch/instant-evals
    # and named by the judge router flag, which the picker reads: "LangWatch Evals (preview)" where it is on,
    # "LangWatch Instant (preview)" where it is off. Only Boolean, Score and Category judges are offered it.
    # Naming scenarios: specs/model-providers/instant-evals-decision-model.feature.

    @integration
    Scenario: The judge model picker shows Instant Evals when released
      Given a project the server releases Instant Evals for
      When a member opens the model picker on an LLM judge
      Then Instant Evals is one of the options

    @integration
    Scenario: The judge model picker hides Instant Evals when not released
      Given a project the server does not release Instant Evals for
      When a member opens the model picker on an LLM judge
      Then Instant Evals is not an option

    @integration
    Scenario: The release flag alone does not put Instant Evals in the picker
      Given a project with release_instant_evals on
      And the server does not release Instant Evals for it, as for a self-hosted install with no license
      When a member opens the model picker on an LLM judge
      Then Instant Evals is not an option

    # A language detection check moved by the upgrade runs on Instant Evals in every project (ADR-286).
    @integration
    Scenario: A judge already on LangWatch's model keeps it in the picker when not released
      Given a project the server does not release Instant Evals for, with or without a model provider
      And an LLM judge saved on langwatch/instant-evals
      When a member looks at that judge
      Then its model is named, and it is one of the options
      And it is not marked as needing an update

    @integration
    Scenario: A project with no model provider can still pick Instant Evals
      Given a project the server releases Instant Evals for, with no model provider configured
      When a member opens the model picker on an LLM judge
      Then Instant Evals is one of the options

    @integration
    Scenario: The score range shows for Instant Evals and not for a provider model
      Given a score judge
      When a member picks Instant Evals as its model
      Then the score range fields are shown
      And they are hidden again when a provider model is picked

    @integration
    Scenario: The score range shows for a judge on its own decision model
      Given a score judge on an own decision model
      When a member opens its settings
      Then the score range fields are shown

  Rule: A judge may pick its own decision model when the organization has the flag

    # ADR-182. The server weighs the own-model flag and the provider keys and answers with the
    # models the project may pick, so nothing offered would fail to run. The browser reads only
    # the judge router flag, to name LangWatch's hosted model.

    @integration
    Scenario: The judge model picker offers the project's own decision models
      Given a project the server releases Instant Evals for
      And the server answers with Instant Evals and an own decision model
      When a member opens the model picker on an LLM judge
      Then Instant Evals is the first option
      And the own decision model is one of the options

    @integration
    Scenario: The picker names a decision model by its catalogue title, an LLM by its id
      Given the server answers with OpenAI Decisions and Azure OpenAI Decisions on gpt-6-luna
      And the project's OpenAI provider offers the LLM gpt-6-luna
      When a member opens the model picker on an LLM judge
      Then both decision rows read "Decisions API", told apart by their provider icon
      And the OpenAI row says "OpenAI's Decisions API, on your OpenAI key."
      And the OpenAI group still lists the LLM as "gpt-6-luna"

    @integration
    Scenario: The picker offers Instant Evals alone when the server offers no own model
      Given a project the server releases Instant Evals for
      And the server answers with the hosted model only
      When a member opens the model picker on an LLM judge
      Then Instant Evals is the only option

    # Own models answer to their own flag, never to the Instant Evals release.
    @integration
    Scenario: The picker offers own decision models when Instant Evals are not released
      Given a project the server does not release Instant Evals for
      And the server answers with Instant Evals and an own decision model
      When a member opens the model picker on an LLM judge
      Then Instant Evals is not an option
      And the own decision model is the only option

    @integration
    Scenario: A judge holding a decision model nobody offers any more asks for an update
      Given a project the server releases Instant Evals for
      And an LLM judge saved on a decision model the server no longer offers
      When a member looks at that judge
      Then the model is marked as needing an update

    @integration
    Scenario: A decision model nobody offers tells the member to pick another model
      Given a project the server releases Instant Evals for
      And an LLM judge saved on a decision model the server no longer offers
      When a member reads why the model needs an update
      Then it tells them the decision model is no longer available to this project
      And it does not ask them to re-add a provider that is enabled already

    @integration
    Scenario: A model whose provider is not enabled still asks for the provider
      Given an LLM judge saved on a model of a provider the project has not stored
      When a member reads why the model needs an update
      Then it names that provider and asks for it to be re-added

    @integration
    Scenario: A judge's model waits for the decision models before it is marked
      Given a project the server releases Instant Evals for
      And an LLM judge saved on an own decision model
      When a member opens its settings before the server answers with the project's models
      Then no model is shown yet, so none is marked as needing an update

    @unit
    Scenario: A judge on an own decision model is answered by Instant Evals
      Given an LLM judge whose model is an own decision model
      When the evaluation runs
      Then Instant Evals answer it, not the evaluation service
      And the picked model is carried to the resolver

    @unit
    Scenario: A judge on an own decision model runs on it
      Given an LLM judge whose model is an own decision model the project may run
      When the evaluation runs
      Then the judge leaf is called with that model

    @unit
    Scenario: A judge whose own decision model cannot run is an error, never moved onto the hosted model
      Given an LLM judge whose model is an own decision model with no key
      When the evaluation runs
      Then it answers an error naming "classifier_key_invalid"
      And LangWatch's classifier is not called

    @unit
    Scenario: A judge holding an own pick with the flag off is an error
      Given an LLM judge whose model is an own decision model
      And the flag is off for the organization
      When the evaluation runs
      Then it answers an error naming "classifier_not_configured"
      And LangWatch's classifier is not called

    @unit
    Scenario: A judge expressing no decision model runs on the project's column
      Given an LLM judge whose model is Instant Evals
      And the project's Instant Evals column is an own decision model
      When the evaluation runs
      Then the judge runs on the project's column

    @unit
    Scenario: A judge on an id the decision model catalogue does not hold runs as it does today
      Given an LLM judge whose model reads like a decision model the catalogue does not hold
      When the evaluation runs
      Then Instant Evals do not answer it
