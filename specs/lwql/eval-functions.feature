Feature: LangWatchQL eval functions — a judged column, computed by the classifier after the query

  As an agent or an engineer writing LangWatchQL
  I want to ask a question of every conversation a statement selects and get a calibrated answer per row
  So that I can search production history by meaning instead of by keyword, in one statement

  Issue: Instant Evals, PR 2b. ADR-136 (amended), ADR-153.

  What the eval functions are:
  - `eval`, `eval_criteria`, `eval_passed`, `eval_score`, `eval_category` and
    `eval_category_probs` are app functions like the extraction ones: a projection UDF in
    ClickHouse, projection-only, alias required, value computed by the application after
    the query runs.
  - Their key is the text to judge. It is normally another app function, so an eval
    function may nest an extraction function one level deep, the only nesting the
    validator allows anywhere. Hydration then runs extraction first and the eval second.
  - A synchronous query judges its own rows, as main did (Alex, 2026-10-06, "Inline eval":
    restore synchronous judging). Several eval calls over the same nested expression are one
    classifier request per row, carrying every question. Rows are never packed together: the
    bench measured 98% agreement on single conversations against 87% with eight packed into
    one request.
  - An Instant Eval run (ADR-153) judges the same statement as a job instead: it pages the
    statement, reads the text through the extraction functions and asks the classifier.
    Its judging is specified in modules/instant-eval/specs/instant-eval-pipeline.feature,
    classifier.feature and instant-eval-cost.feature.
  - Analytics reaches the judge through InstantEvalApi.judgeQuery, which holds the budget,
    judges and records the spend once (Alex, 2026-10-08, round 34: through a channel bound to InstantEvalApi, no peer).
    Cutting a conversation to the judge's budget is @unimplemented: hydration does not yet
    know the judge's limits.

  Background:
    Given a project whose credential holds analytics:view
    And the caller holds the captured-input and captured-output permissions
    And Instant Evals are enabled for the project
    And a classifier is configured for the deployment

  # ---------------------------------------------------------------------------
  # What a statement may say
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An eval function used outside the projection is told what to do instead
    Given a statement calling eval in its WHERE clause
    When the statement is validated
    Then it is refused for the position the call is in
    And the refusal does not tell the caller to filter on a plain column, because an eval answers after the query runs
    And it says to filter the rows the statement returns, or to run it as an Instant Eval and read the matched results

  @unit
  Scenario: An extraction function used outside the projection keeps its advice
    Given a statement calling conversation in its WHERE clause
    When the statement is validated
    Then it is refused for the position the call is in
    And the refusal tells the caller to project it and filter, group or sort on a plain column

  @unit
  Scenario: One question over an extracted conversation is accepted and planned
    Given a statement selecting eval(conversation(ConversationId), 'The customer sounds annoyed') AS annoyed
    When the statement is validated
    Then it is accepted
    And the hydration plan names the column "annoyed", the function "eval" and the nested function "conversation"

  @unit
  Scenario: An eval over a plain column needs no extraction read
    Given a statement selecting eval(CapturedOutput, 'The answer is an apology') AS apology
    When the statement is validated
    Then it is accepted
    And the plan records no nested function, because the column already holds the text

  # ---------------------------------------------------------------------------
  # What a query hands back
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An eval written over an extraction is read as that extraction
    Given a hydration plan holding eval over conversation in the column "transcript"
    When the extraction half of the plan is taken
    Then the column holds the conversation call

  @unit
  Scenario: An eval written over a plain expression is left to the column
    Given a hydration plan holding eval over a plain column
    When the extraction half of the plan is taken
    Then the call is dropped, because the column already holds the text

  @unit
  Scenario: A page read for a run holds the text that would be judged, not a verdict
    Given a statement projecting eval over conversation, and one trace id
    When the page is read for judging
    Then the judged column holds the conversation text
    And no classifier was called

  @unit
  Scenario: The judged column carries the probability, not the conversation key
    Given a conversation the classifier answers with a probability of 0.9
    When a statement projecting eval(conversation(ConversationId), 'The customer sounds annoyed') AS annoyed is hydrated
    Then the column holds 0.9
    And the column type is reported as Nullable(Float64)

  @unit
  Scenario: Three questions over one text cost one classifier request per row
    Given a statement projecting eval, eval_score and eval_category over the same conversation expression
    When the statement is hydrated over one row
    Then the classifier received exactly one request
    And that request carried three questions
    And each column holds the answer to its own question

  @unit
  Scenario: Two different texts in one statement are two requests per row
    Given a statement projecting an eval over the conversation and an eval over the trace digest
    When the statement is hydrated over one row
    Then the classifier received two requests

  @unit
  Scenario: An eval over a plain column is judged on the column's own text and reads no trace
    Given a statement selecting eval(CapturedOutput, 'The answer is an apology') AS apology
    When the statement is hydrated
    Then the classifier was asked about the column's own text
    And no trace was read

  @unit
  Scenario: Each eval function reports the answer its kind names
    Given a classifier answering a probability of 0.8, a level distribution and a category distribution
    When the four eval functions are hydrated
    Then eval holds the probability
    And eval_passed holds 1 when the probability is at or above its threshold and 0 below it
    And eval_score holds the probability-weighted mean inside the declared range
    And eval_category holds the most likely option name
    And eval_category_probs holds a JSON object of option name to probability

  # ---------------------------------------------------------------------------
  # Nesting: one level, extraction only
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An eval nested inside an eval is refused
    Given a statement selecting eval(eval(conversation(ConversationId), 'a'), 'b') AS nested
    When the statement is validated
    Then it is refused with APP_FUNCTION_POSITION

  @unit
  Scenario: An extraction function nested two levels deep is refused
    Given a statement nesting an extraction function inside another extraction function inside an eval
    When the statement is validated
    Then it is refused with APP_FUNCTION_POSITION

  @unit
  Scenario: An extraction function still may not nest an eval function
    Given a statement selecting conversation(eval(CapturedOutput, 'a')) AS transcript
    When the statement is validated
    Then it is refused with APP_FUNCTION_POSITION

  @unit
  Scenario: An eval in WHERE is refused rather than silently comparing the text
    Given a statement filtering on eval(CapturedOutput, 'anything') > 0.5
    When the statement is validated
    Then it is refused with APP_FUNCTION_POSITION

  @unit
  Scenario: Sorting by an eval's alias is refused rather than sorting by the text it judges
    Given a statement projecting eval_score(CapturedOutput, 'How polite', 1, 5) AS s
    When it orders by s, or by the eval's position in the SELECT list
    Then it is refused with APP_FUNCTION_POSITION
    And the message says to run the eval first and sort over the judgments view
    And ordering the same statement by TraceId is accepted

  @unit
  Scenario: Grouping or filtering on an eval's alias is refused
    Given a statement projecting eval_score(CapturedOutput, 'How polite', 1, 5) AS s
    When it names s in GROUP BY, HAVING or WHERE
    Then it is refused with APP_FUNCTION_POSITION

  # ---------------------------------------------------------------------------
  # Arguments
  # ---------------------------------------------------------------------------

  @unit
  Scenario: eval takes two arguments, and the criteria form is its own function
    Given a statement calling eval with a criteria argument
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT
    And the message names eval_criteria as the function that takes one

  @unit
  Scenario: The criteria argument is two strings, what counts as yes and what does not
    Given a statement calling eval with a criteria array holding one string
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: A category needs between two and 255 options
    Given a statement calling eval_category with a single option
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: A category option is written as name and description
    Given a statement calling eval_category with an option that has no description
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: A score range must run upwards
    Given a statement calling eval_score with a minimum above its maximum
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: A score range holds at most ten levels
    Given a statement calling eval_score with a range of zero to ten
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT
    And the message names the ten-level ceiling the judge holds

  @unit
  Scenario: A threshold outside zero to one is refused
    Given a statement calling eval_passed with a threshold of 2
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: An instruction read from a column rather than written in the query is refused
    Given a statement calling eval with a column as its instructions
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  # ---------------------------------------------------------------------------
  # Gating
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An eval function is refused while Instant Evals are not enabled for the project
    Given Instant Evals are not enabled for the project
    When a statement calling eval is validated
    Then it is refused with APP_FUNCTION_GATED
    And the message says to run the query from one project, and that on LangWatch Cloud, past the free allowance, Instant Evals take a plan, a card or credits

  @unit
  Scenario: An eval function is refused when the deployment has no classifier
    Given no classifier is configured for the deployment
    When a statement calling eval is validated
    Then it is refused with APP_FUNCTION_GATED

  # A judgement is charged to a project. A key that reads several has no single
  # owner for the bill, so judging is refused for it rather than attributed to
  # whichever project the key happened to list first.
  @unit
  Scenario: An eval function is refused for a key that reads more than one project
    Given a key that can read two projects
    And Instant Evals are enabled for both of them
    When the caller asks whether Instant Evals are open to it
    Then the answer is no

  @unit
  Scenario: A key that reads one project is judged on that project's own Instant Evals access
    Given a key that can read one project
    And Instant Evals are enabled for it
    When the caller asks whether Instant Evals are open to it
    Then the answer is yes

  # The release flag governs LangWatch's own model only (ADR-182): a project on its own decision
  # model, or an organization that switched Instant Evals on, calls eval functions without it.
  @unit
  Scenario: Eval functions open on Instant Evals' own answer, not on the release flag
    Given the Instant Evals release flag is off for the project
    And Instant Evals are enabled for the project because it runs on its own decision model
    When a statement calling eval is run
    Then the eval gate is open
    And Analytics never reads the release flag for it

  @unit
  Scenario: The schema publishes eval functions as unavailable while they are gated
    Given Instant Evals are not enabled for the project
    When the schema endpoint is asked for the functions section
    Then every eval function is listed with available false
    And the extraction functions keep the availability their permissions give them

  @unit
  Scenario: An eval function still needs the content permissions its text carries
    Given a caller who does not hold the captured-output permission
    When a statement calling eval over a conversation is validated
    Then it is refused with APP_FUNCTION_GATED

  # ---------------------------------------------------------------------------
  # Budget, failure and cost
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A query whose text volume exceeds the per-query budget is refused
    Given a statement whose rows would send more tokens than the per-query budget allows
    When it is executed
    Then it is refused with instant_eval_query_budget_exceeded
    And the refusal names the estimated tokens and the budget
    And the remediation tells the caller to run the statement as a job

  @unit
  Scenario: A classifier that fails for the whole query is a platform refusal
    Given a classifier that refuses every request
    When a statement calling eval is executed
    Then it is refused with instant_eval_classifier_unavailable
    And the fault is recorded as the provider's

  @unit
  Scenario: A row the classifier could not judge is skipped rather than guessed
    Given a classifier that refuses one row of five and answers the rest
    When the statement is hydrated
    Then that row's judged columns are null
    And the result carries the INSTANT_EVAL_SKIPPED diagnostic naming one row
    And the other four rows hold their answers

  @unit
  Scenario: A statement that judges nothing resolves no gate and builds no classifier
    Given a statement that calls no eval function
    When it is executed
    Then the project's Instant Evals gate is never resolved
    And no classifier is built for the query

  @unit
  Scenario: A text the classifier failed on is skipped, not reported as a missing key
    Given a classifier that drops one text of two and answers the other
    When the statement is hydrated
    Then the dropped row's judged column is null
    And the result reports one skipped judgement naming the classifier failure
    And no key is reported as unresolved, because both keys found their text

  @unit
  Scenario: A cancelled query stops judging instead of paying out the rest
    Given a query being judged row by row
    When the caller cancels it
    Then no further text is sent to the classifier
    And the cancellation reaches the request already in flight
    And the query fails as cancelled rather than answering with null columns

  @unit
  Scenario: A query that judged nothing reports no spend
    Given a statement whose every key resolved to no text
    When it is executed
    Then no spend record is reported

  @unit
  Scenario: One spend record is reported per query
    Given a statement that judged three conversations
    When it is executed
    Then one spend record is reported for the project with the classifier's input tokens
    And it names no run, because a synchronous query has none
    And its cost is the classifier's own cost
    And the customer price carries the platform markup

  @unit @integration
  Scenario: With the search router flag off a judged query sends no route
    Given the search router flag is off for the project's organization
    When a statement with an eval function is executed
    Then every classifier request carries no route and no cost ceiling
    And the query is held at the query token budget priced at the judge's hold rate, as before

  @unit @integration
  Scenario: With the search router flag on a judged query is routed under its cost ceiling
    Given the search router flag is on for the project's organization
    When a statement with an eval function is executed
    Then every classifier request carries the "search" route and the query's one cost ceiling
    And the ceiling is the one its rows and the deployed prices give it, as in ADR-190 decision 13
    And the query is held at that ceiling times the markup, the most it can be charged
    And its spend is recorded once, priced from the summed cost of its calls at the markup
    And the flag is read for the project within its organization, so an organization rule applies
    And a row the ceiling has no room for is a null cell skipped as "query_cost_ceiling"
    And LangWatch's own decision model passes the route and ceiling on to the judge
    And a project on its own decision model, or an install judging through Connect, sends neither
    And the module reads the real search router flag, so the flag alone turns routing on or off

  @unit
  Scenario: A routed query's ceiling comes from its rows and the deployed prices
    Given a routed query, its rows, and the worst case and rates the judge names for them
    When its ceiling is set
    Then it covers every row at those rates plus one worst case, so no row is skipped for the flat rate
    And a text an LLM is asked first of counts as the LLM keeps it, not as the classifier would cut it
    And the worst case is that of the dearest request, which may ask many questions of a short text
    And a shorter text whose length sends it to dearer models sets that worst case when it is the dearest
    And it leaves room for all the sends at once, up to the token budget at the flat rate
    And a query the judge names no worst case for keeps the token budget at the flat rate

  @unit
  Scenario: Either flag routes a judged query; the routed flag alone routes yes or no only
    Given the routed Instant flag is on for the project's organization and the search router flag is off
    When a statement with only yes or no eval functions is executed
    Then the query is routed as if the search router flag were on
    And a statement with a score or category eval function is not routed by the routed flag alone
    And the search router flag alone still routes the query whatever its questions, as before

  @unit
  Scenario: The every-call flag routes a judged query or a run whatever its questions
    Given the every-call routed Instant flag is on for the project's organization
    When a statement or a run asks a score or a category
    Then it is routed, held and charged as a yes or no one is

  @unit
  Scenario: A judged query or run is routed where no hosted classifier can answer
    Given every routed Instant flag is off and the route table names no hosted classifier
    When a statement with an eval function is executed or a run is created
    Then it is routed, so it is priced and bounded as the routed call it becomes
    And it is when the flags cannot be read either
    And a run on the project's own decision model is not

  @unit @regression
  Scenario: A failed read keeps a run bounded where no hosted classifier can answer
    Given the project's organization or its decision model cannot be read
    When a run is created and the route table names no hosted classifier
    Then it is routed, so it carries a cost ceiling
    And where a hosted classifier can answer it is created unrouted rather than refused

  @unit
  Scenario: A routed query or run needs a search table, or it keeps today's call
    Given the routed Instant flag is on and the deployed route table sends no search slot to an LLM
    When a statement with an eval function is executed or a run is created
    Then it sends no route, so its price, ledger name and kept results are today's

  @unit @regression
  Scenario: A project on its own decision model is not held at the routed ceiling
    Given the search router flag is on for the project's organization
    And the project judges on its own decision model
    When a statement with an eval function is executed
    Then every classifier request carries no route and no cost ceiling
    And the query is held at the query token budget priced at the judge's hold rate, not the ceiling
    And a free organization with less than the ceiling but more than that hold left still runs it

  @unit
  Scenario: A routed query's ceiling holds sends up to the ceiling and no further
    Given a routed query's cost ceiling
    When sends hold their worst cases
    Then a send is held while what was billed plus what is held stays within the ceiling
    And a send that would pass it even with nothing held is refused at once and holds nothing
    And a settled send frees its hold and counts what it was billed
    And a worst case that is not a finite cost is never held

  @unit
  Scenario: A send that fits only once sends in flight settle waits for them
    Given a routed query whose rows are judged in parallel
    When the worst cases held for sends in flight leave no room for the next send
    Then that send waits, in the order asked, until enough holds settle and then is held
    And it is refused only once what was billed leaves it no room with nothing held
    And a later send that would fit now still waits behind an earlier one
    And a caller's stop ends the wait with the stop, holding nothing, and wakes the sends behind it
    And a large query whose real cost stays under the ceiling skips no row as "query_cost_ceiling"

  @unit
  Scenario: LangWatch's cloud judge passes a routed query's route and ceiling to the judge
    Given a routed query's classifier request
    When LangWatch's cloud judge sends it
    Then the Instant Evals judge receives its route and its cost ceiling

  @unit
  Scenario: A conversation past the judge's budget is cut through the bounded renderer, keeping both ends
    Given an eval over a conversation far longer than the judge's budget
    When the statement is hydrated
    Then the text sent keeps the close of the conversation
    And it keeps the opening of the conversation
    And it names how many turns were dropped from the middle
    And the cell reports itself truncated

  @unit
  Scenario: A conversation inside the judge's budget is sent whole and not marked truncated
    Given an eval over a conversation smaller than the judge's budget
    When the statement is hydrated
    Then the whole conversation is sent
    And the cell does not report itself truncated

  # ---------------------------------------------------------------------------
  # Against a real server
  # ---------------------------------------------------------------------------

  @integration
  Scenario: The eval functions are provisioned as projection UDFs like every other app function
    When the shipped provisioning statements have been applied
    Then the server holds an eval function for every declared name
    And each one is reported as our own SQL user-defined function

  @integration
  Scenario: A statement calling an eval function is recorded verbatim and hands back its text
    Given a statement projecting eval over a column, with a trailing comment
    When it runs as the restricted identity
    Then the server's query log holds the submitted text byte for byte, comment included
    And the column carries the text the call was given, which is what the application judges

  # ---------------------------------------------------------------------------
  # What the published examples teach
  # ---------------------------------------------------------------------------

  # Agents copy the published example. A question about what the agent did is
  # decided by a tool result, which `conversation` names but does not hold.
  @unit
  Scenario: The eval function examples judge the thread's steps view
    Given the published eval function catalog
    When each eval function's example is read
    Then its text is llm_readable_thread over the conversation
    And no example judges the chat-only conversation view
