Feature: The Instant Eval run on the queue, plan, judge page by page, finish

  As the platform
  I want a judged statement to run as a job with progress, cancellation and safe redelivery
  So that a hundred thousand rows can be judged without a caller holding a request open

  Issue: Instant Evals, PR 4. ADR-153.

  The shape:
  - Pass one collects the keys only, so the run knows its total before it spends anything.
  - Pass two runs the same statement per page, bound to that page's trace ids, which is
    where the extraction and eval functions hydrate under the key cap.
  - Events carry ids and numbers only. A hundred thousand rows with three questions is a
    couple of hundred events, not three hundred thousand.
  - Redelivery is safe because a page is idempotent by its own key and the judgements land
    in a replacing table.

  Background:
    Given a project with the Instant Evals flag on
    And a classifier that answers every question

  # ---------------------------------------------------------------------------
  # The topology
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A requested run is planned, judged page by page, and finished
    Given a statement matching twelve hundred rows and a page size of five hundred
    When the run is requested
    Then the run is planned with a total of twelve hundred
    And three pages are judged in order
    And the run finishes with its progress equal to its total

  @unit
  Scenario: The worker mounts one run projection, eight commands and the process manager
    Given the Instant Eval pipeline
    When the worker builds it
    Then the run's counters are projected on a row keyed by the run
    And the eight commands and the run's process manager are mounted
    And no map projection or subscriber is mounted, because a page writes its own rows

  @unit
  Scenario: Every event of a run is keyed by the run, so its pages fold in order
    Given two runs of one project judging at the same time
    When their events are appended
    Then each event carries its own run as the aggregate
    And the project has one queue lane, so a run's pages never overtake each other

  @unit
  Scenario: A page recorded twice carries one event key, and the next page its own
    Given a page that has already been recorded
    When the same page is recorded again
    Then it carries the event key of the first, so the second append collapses
    And the queue dedups the redelivery inside the page's own window
    And the next page carries a key of its own, so it is counted separately

  @unit
  Scenario: A finish delivered twice is one finish
    Given a run that has already finished
    When the finish is delivered again
    Then it carries the same event key as the first

  @unit
  Scenario: A page that arrives after a later one does not rewind the run
    Given a run that has counted its third page
    When its second page arrives
    Then the run's cursor and counters are unchanged and nothing is asked for

  @unit
  Scenario: A page never exceeds the key cap of the statement's own functions
    Given a run whose statement extracts conversations, whose keys cap lower than a page
    When the run is planned
    Then the page is cut to that cap, rather than failing the run on it

  @unit
  Scenario: A statement over traces keeps the full page
    Given a run whose statement extracts traces
    When the run is planned
    Then the page stays at the default size

  @unit
  Scenario: A large-text page stays small even when the cap is higher
    Given a run whose texts are large and whose key cap is not the binding one
    When the run is planned
    Then the smaller of the two bounds is the page size

  @unit
  Scenario: Pass one selects the keys and nothing else
    Given a statement projecting a judged column
    When the key pass is composed
    Then it selects the trace id, the thread id and the occurrence time from the statement
    And the statement inside it is the caller's own text, unchanged

  @unit
  Scenario: The run's total comes from a count rather than from every key
    Given a run limited to ten thousand rows
    When the run is planned
    Then the count runs bounded one row past the limit
    And the reported total is the limit when the selection is larger

  @unit
  Scenario: A read that came back truncated fails the step
    Given a read the executor cut short at its byte ceiling
    When the count or the key pass reads it
    Then the step fails rather than reporting a smaller answer

  @unit
  Scenario: Pass one makes no judgement
    Given a statement projecting a judged column
    When the key pass runs
    Then the classifier is never called

  @unit
  Scenario: A page binds its own trace ids into the statement
    Given a page of five hundred trace ids
    When the page pass is composed
    Then the statement is wrapped so only those trace ids are returned
    And the caller's own text is unchanged inside it

  @unit
  Scenario: A page of large texts is smaller than a page of small ones
    Given a statement whose sampled texts average more than twelve kilobytes
    When the page size is chosen
    Then it is a hundred rows rather than five hundred

  @unit
  Scenario: A page never exceeds the key cap of the statement's own functions
    Given a run whose statement extracts conversations, whose keys cap lower than a page
    When the run is planned
    Then the page is cut to that cap, rather than failing the run on it

  @unit
  Scenario: A statement over traces keeps the full page
    Given a run whose statement extracts traces
    When the run is planned
    Then the page stays at the default size

  @unit
  Scenario: A large-text page stays small even when the cap is higher
    Given a run whose texts are large and whose key cap is not the binding one
    When the run is planned
    Then the smaller of the two bounds is the page size

  @unit
  Scenario: The next page is read while the current one is judged
    Given a run whose classifier is busy with a page
    When that page is being judged
    Then the next page's keys, rows and texts are read before the judging resolves
    And the intent that asks for the next page is handed what was read, so it is read once
    And one page is judged at a time
    And an intent asking for a different page, a cancellation or a failed page drops what was read ahead

  # ---------------------------------------------------------------------------
  # Progress
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A judged page reports ids and counts, never text
    Given a page of judged rows
    When the page event is built
    Then it carries trace ids, question ids and numbers
    And it carries no judged text

  @unit
  Scenario: The run row is folded from the page events
    Given a run that has judged two pages
    When the fold runs
    Then the run row holds the progress, the matches per question, the failures, the skips and the tokens
    And the row lives in ClickHouse beside the judgements, keyed by the tenant and the run
    And the fold lays the counters over the definition the service wrote without rewriting it

  @unit
  Scenario: A statement with one row per span pages by the trace and the span
    Given a statement that projects a span id
    When a page is composed
    Then the key pass orders by the trace and the span together
    And a later page's cursor carries both halves
    And a statement projecting no span id pages by the trace alone

  @unit
  Scenario: A statement with one row per span writes one judgement per span
    Given a page holding two spans of one trace
    When it is mapped
    Then each span is its own judgement rather than one overwriting the other

  @unit
  Scenario: A page drops the rows of a trace it shares with the next page
    Given a page read that brought back a neighbour's span rows
    When the page's rows are taken
    Then only the pairs the page owns are kept
    And no row the page does not own is judged

  @integration
  Scenario: A run over several rows per trace judges every row
    Given a statement with two rows per trace
    When the run is driven to its end
    Then every row is judged and none is skipped by the page boundary

  @unit
  Scenario: A matched judgement is one that passed, scored or landed on a label
    Given a page holding a passing boolean, a score and a category
    When the matches are counted
    Then the boolean counts as matched only when it passed
    And the score and the category count as judged rather than matched
    And the run's own matched total counts the boolean questions only
    And it is absent for a run that asked no boolean question

  # ---------------------------------------------------------------------------
  # Cancellation, stalls and redelivery
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A cancelled run stops between pages
    Given a run in progress
    When cancellation is requested
    Then the next page is not judged
    And the run finishes as cancelled with the progress it reached

  @unit
  Scenario: A page stopped part way keeps the judgements it made
    Given a page whose judging is stopped after some rows answered
    When the page is written
    Then the rows that answered are written with their verdicts
    And a row the stop reached before its answer is written as skipped, naming the stop
    And the rows after the last judged one are not written
    And the page's tokens are the tokens of the rows that answered
    # A stop used to throw the whole page away, verdicts and usage together,
    # so a caller could start and cancel first pages without the free
    # allowance ever seeing what was judged.

  @unit
  Scenario: A page judges under a deadline inside its lease
    Given a page intent leased for ten minutes
    When the page is judged
    Then the judging stops before the lease lapses, with a margin to write what was judged
    And the page reports the last judged key as its cursor and that more is left
    And the next intent asks for the rows after that key
    # Past the lease another dispatcher may lease the same intent and judge
    # the page again, paying for it twice.

  @unit
  Scenario: A page with no lease left is not started
    Given a page intent whose lease has less than the margin left
    When the page is judged
    Then nothing is read or judged
    And the intent fails so the outbox delivers it again under a fresh lease

  @unit
  Scenario: A page cancelled part way ends the run where it got to
    Given a page whose judging is stopped by a cancellation
    When the page is written
    Then the rows that answered are written
    And the page reports no next page, because the run is finishing

  @integration
  Scenario: A run whose pages stop arriving is failed by the watchdog
    Given a run whose last page landed more than fifteen minutes ago
    When the watchdog runs
    Then the run is failed with the stalled reason

  # An operator can pause a pipeline, a job type or a tenant on the queue, or drain
  # its work. The run's own commands are then held back, so neither its progress nor
  # the watchdog's failure reaches the row. The read applies the watchdog's bound plus
  # a minute, so a run that reads as stalled is always one the pipeline stalls too.

  @unit
  Scenario: A run whose start never reached the pipeline reads as stalled
    Given a run accepted more than sixteen minutes ago whose request was held back on the queue
    When the run or its progress is read
    Then it reads as failed with the stalled reason, not as queued

  @unit
  Scenario: A running run whose row stopped moving reads as stalled
    Given a running run whose row was last written more than sixteen minutes ago
    When the run is read
    Then it reads as failed with the stalled reason
    And it keeps the progress and price it reached

  @unit
  Scenario: A request that reaches the pipeline after the stall bound fails instead of planning
    Given a run whose request is applied more than fifteen minutes after it was accepted
    When the request lands
    Then nothing is planned or judged
    And the run is finished failed with the stalled reason

  @unit
  Scenario: A plan or page that lands after the stall bound fails the run instead of going on
    Given a running run whose last activity was more than fifteen minutes ago
    When its plan or a judged page lands
    Then no further page is asked for
    And the run is finished failed with the stalled reason, counting the page's spend once

  @unit
  Scenario: A page of a run that already reads as stalled judges nothing
    Given a running run whose row was last written more than sixteen minutes ago
    When one of its held-back pages runs
    Then no judge call is made and the page comes back empty

  @integration
  Scenario: A redelivered page writes the same judgements rather than doubling them
    Given a page that has already been judged
    When the same page is delivered again
    Then the run's progress is unchanged
    And the judgements table holds one row per trace and question

  @unit
  Scenario: A judged page whose record fails once is sent again and charged once
    Given the last page of a run was judged and its record fails to send the first time
    When the record is sent again and lands
    Then the page is judged once, so the model is paid once
    And the run finishes counting the page's rows and spend once
    And a first send that landed although it reported a failure is still counted once

  @unit
  Scenario: A judged page whose record never sends is logged with its spend and fails the run
    Given a page that was judged and whose record fails on every send
    When the sends are used up
    Then the page is not judged again, and the step does not throw
    And the page's rows, tokens and cost are logged at error, naming the run and the page
    And the run finishes as failed with the stalled reason, billing the pages recorded before it

  @unit
  Scenario: A page that mostly failed is thrown so the queue delivers it again
    Given a page where more than half the rows could not be judged
    When the page is judged
    Then it throws rather than recording a mostly empty page

  @unit
  Scenario: A page the judge could not answer at all fails with the judge's own reason
    Given a page where every row failed with the same handled reason, such as "connect_unreachable"
    When the page is judged
    Then it throws that reason, so the run that fails carries it as its error code
    And nothing is written

  @unit
  Scenario: A run page whose every row was refused for the decision model's key fails with that reason
    Given a project on its own decision model whose key was refused for every row of a page
    When the page is judged
    Then it throws "instant_eval_decision_model_key_invalid", which the outbox will not retry
    And nothing is written, so the run fails instead of reading as "nothing matched"

  @unit
  Scenario: A run page with only some rows refused for the key, or skipped for another reason, is recorded
    Given a page where some rows were refused for the key and the rest answered, or where every row was skipped as "classifier_not_configured"
    When the page is judged
    Then the page is recorded with those rows as skips

  @unit
  Scenario: A run page refused for LangWatch's own key is recorded, not blamed on the customer
    Given a project on LangWatch's decision model whose key was refused for every row of a page
    When the page is judged
    Then the page is recorded with those rows as skips

  @unit
  Scenario: A step failing with a refusal the outbox will not retry records the page's failure on that attempt
    Given a page step that throws a handled refusal the outbox will not retry, such as "connect_unreachable"
    When it fails on its first attempt
    Then the page's failure is recorded with that refusal's code
    And the step writes no finish itself, so the run's process manager finishes the run
    And the step does not throw, so the run never waits on a delivery that will not come

  @unit
  Scenario: A finish whose outcome cannot be recorded is retried while attempts remain
    Given a finish step whose outcome write fails on an attempt before the last
    When the step runs
    Then it throws so the outbox delivers the finish again

  @unit
  Scenario: A finish whose outcome cannot be recorded stops retrying on the last attempt
    Given a finish step whose outcome write fails on its last attempt
    When the step runs
    Then it logs the failure and does not throw
    And nothing else is recorded

  @unit
  Scenario: A finish whose outcome is refused in a way the outbox will not retry is not rethrown
    Given a finish step whose outcome write fails with a refusal the outbox will not retry
    When it fails on its first attempt
    Then it does not throw

  @unit
  Scenario: A retried finish asks for the same spend row and records the outcome once
    Given a finish step whose outcome write failed on its first attempt
    When the finish is delivered again and the write lands
    Then the executor is asked to finish the same run with the same payload
    And the outcome is recorded once

  @unit
  Scenario: A page failure whose finish is redelivered ends the run failed
    Given a running run whose page failed with "instant_eval_not_found"
    And the finish the process manager asked for fails to record on its first attempt
    When the finish is delivered again and the write lands
    Then the first attempt throws so the outbox redelivers
    And the finish is recorded as failed with "instant_eval_not_found"
    And the run's projection reports it failed with "instant_eval_not_found"

  @unit
  Scenario: A step whose run row is not visible yet is retried rather than failed
    Given a plan or judge-page step whose run lookup finds no row on an attempt before the last
    When the step runs
    Then it throws "instant_eval_not_found" as a platform fault the outbox will retry
    And the step rethrows and records no finish and no page failure on that attempt

  @unit
  Scenario: A plan whose run row appears on a retry plans the run
    Given a plan step that finds no run row on its first attempt
    When the row is visible on the second attempt
    Then the plan is recorded once
    And the run is not failed

  @unit
  Scenario: A judged page whose run row appears on a retry is judged
    Given a judge-page step that finds no run row on its first attempt
    When the row is visible on the second attempt
    Then the page is judged and recorded
    And no page failure is recorded

  @unit
  Scenario: A plan whose run row never appears fails the run on the last attempt
    Given a plan step that finds no run row on its last attempt
    When it fails
    Then the run is finished failed with "instant_eval_not_found"
    And the step does not throw, so the outbox does not redeliver

  @unit
  Scenario: A judged page whose run row never appears fails the page on the last attempt
    Given a judge-page step that finds no run row on its last attempt
    When it fails
    Then the page's failure is recorded with "instant_eval_not_found"
    And the step does not throw, so the outbox does not redeliver

  @unit
  Scenario: A customer-fault refusal is still not retried
    Given a plan step that throws a customer-fault "instant_eval_not_found"
    When it fails on its first attempt
    Then the run is finished failed on that attempt

  @unit
  Scenario: A read of a run the project does not hold stays a customer's not-found
    Given a project that holds no run with the id asked for
    When the run is read over REST
    Then the read refuses with the customer's not-found error (404 instant_eval_not_found)
    And it is not the retryable not-visible one

  @unit
  Scenario: A page the judge could not answer for mixed reasons fails as the judge being unavailable
    Given a page where every row failed, for different reasons or none a caller can act on
    When the page is judged
    Then it throws "instant_eval_classifier_unavailable"

  @unit
  Scenario: A page that partly failed is recorded with its failures counted
    Given a page where a tenth of the rows could not be judged
    When the page is judged
    Then the page is recorded and the failures are counted

  @unit
  Scenario: A page asks again for the rows a passing refusal left unsent
    Given a run's page where a hosted model switch could not be read for some of the rows
    When the page is judged
    Then only those rows are asked again, after a short wait each time
    And their verdicts are recorded beside the others, with no skip counted

  @unit
  Scenario: A page whose refusal does not pass is judged again rather than recorded skipped
    Given a run's page where some rows stay unsent after every wait
    When the page is judged
    Then it throws "instant_eval_classifier_unavailable", so the outbox judges the page again
    And what was answered is kept first, so the retry recalls it where results are kept

  @unit
  Scenario: A page stopped while it waits to ask again leaves those rows unjudged
    Given a run's page waiting to ask again for the rows left unsent
    When the run is cancelled or the page's deadline passes
    Then the wait ends at once and nothing more is sent
    And those rows are named as unjudged, not as skipped

  @unit
  Scenario: A judged query records the skip instead of asking again
    Given a judged query where a hosted model switch could not be read for some of the rows
    When its rows are judged
    Then those rows are skipped as classifier_provider_unavailable, and the caller does not wait

  @unit
  Scenario: A classifier send whose usage was lost keeps its hold on the run's ceiling
    Given a page or judged query with a cost ceiling and no route
    When the classifier answers a send and its usage is lost, whether the call is skipped or throws
    Then that send settles on the ceiling at its whole hold

  # ---------------------------------------------------------------------------
  # What is written
  # ---------------------------------------------------------------------------

  @integration
  Scenario: One judgement row is written per trace and question
    Given a run with two questions over three traces
    When the run finishes
    Then six judgement rows are written
    And each row carries the run, the trace, the question and its verdict

  @integration
  Scenario: No judged text is stored
    Given a finished run
    When the judgements are read
    Then no column holds the text that was judged

  @unit
  Scenario: A finished run reports its spend once
    Given a run that judged a thousand texts
    When it finishes
    Then exactly one spend record is reported for the run
    And it carries our cost, the customer price and the tokens

  # ---------------------------------------------------------------------------
  # What a page sends to the classifier, and what comes back into its rows
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Every question about one text is one classifier request
    Given a page row whose questions are all about the same text
    When the page's requests are built
    Then there is one request carrying every question
    And rows are never packed together into one request

  @unit
  Scenario: Questions about different texts are separate requests
    Given a page row with one question about the conversation and one about the last answer
    When the page's requests are built
    Then there is one request per text

  @unit
  Scenario: A row whose extraction found no text is not sent
    Given a page holding a row with an empty text and a row with a conversation
    When the page's requests are built
    Then only the row with a conversation has a request

  @unit
  Scenario: A page whose questions leave no room for text is refused before anything is sent
    Given questions that alone fill the classifier's state
    When the page's requests are built
    Then the run fails with instant_eval_questions_too_long
    And nothing is sent to the classifier

  @unit
  Scenario: A page that would send more text than its rows could carry is refused before anything is sent
    Given a page whose texts together exceed the token budget its rows allow
    When the page is checked against its ceiling
    Then the run fails with instant_eval_query_budget_exceeded naming the estimated tokens and the budget
    And nothing is sent to the classifier

  @unit
  Scenario: Each verdict lands in its own column and unanswered rows are named
    Given a page where one row was answered, one was not reached and one had no text
    When the rows are written
    Then the answered row holds its verdict in the question's column
    And the row that was not reached is named as unjudged
    And the row with no text is null without being named as unjudged

  @unit
  Scenario: A question the classifier declined is null and does not make its row unjudged
    Given a page row whose only question the classifier declined
    When the rows are written
    Then the cell is null
    And no row is named as unjudged

  # Every pass re-validates the caller's statement with the full policy, then
  # runs it inside a wrapper Analytics composes from the pass's kind (probe,
  # count, keys, sample, page). A caller names a kind and never sends wrapper SQL.
  @unit
  Scenario: A statement calling eval at the top level runs its passes
    Given a statement that calls eval in its top-level projection
    And the project may call eval functions
    When each pass kind runs it
    Then the statement is re-validated and accepted
    And the pass reaches the database inside its wrapper as the caller's restricted identity

  @unit
  Scenario: A pass re-validates its statement with the full policy
    Given a statement the query policy refuses
    When a pass is asked to run it
    Then the pass is refused with the policy's own code
    And nothing reaches the database

  @unit
  Scenario: A pass cannot carry SQL of its own
    Given a pass naming wrapper SQL, an unknown kind or an unlisted key column
    When it is asked to run
    Then it is refused before anything reaches the database

  # --- Routed runs (ADR-190 decision 14) ---

  @unit
  Scenario: Runs route with the routed flag, never with the queries-only flag
    Given a project whose organization has the routed Instant flag on
    When a run is created
    Then the decision is read once, at creation, for the project within its organization
    And the queries-only search router flag never routes a run

  @unit
  Scenario: A run is never routed on an own decision model or a non-yes/no column
    Given the routed Instant flag is on
    When a run is created on an own decision model, with a score or category column, or with no search table
    Then it is created unrouted, with today's event, intents, hold and price

  @unit
  Scenario: A flag or leaf read that fails leaves the run unrouted
    Given the routed Instant flag or the judge's routed read throws at creation
    When a run is created
    Then it is created unrouted rather than refused

  @unit
  Scenario: A routed run is created with a frozen cost ceiling and holds that ceiling
    Given a run that routes
    When it is created on a free plan
    Then its estimate is taken, and the request carries the estimate's cost ceiling
    And the free budget holds the ceiling at the markup, the same number the estimate showed

  @unit
  Scenario: A routed run on a paid plan has a ceiling and holds nothing
    Given a run that routes on a paid plan
    When it is created
    Then it carries its ceiling and holds nothing

  @unit
  Scenario: A routed run is never created without an estimate
    Given a run that routes on a paid plan whose estimate cannot be taken
    When it is created
    Then it is refused, never run without a ceiling

  @unit
  Scenario: A run that is not routed is created exactly as before
    Given a run that does not route
    When it is created
    Then the request, intents and hold carry no routed field and no estimate is taken for a paid plan
    And its page judges send no route and no cost ceiling

  @unit
  Scenario: A run created unrouted is held to its shown price once no hosted classifier is left
    Given a run created unrouted at the published rate, before the judge's table named no hosted classifier
    When one of its pages is judged
    Then the page sends the search route under a ceiling of its tokens at the published rate
    And a row the ceiling has no room for is skipped as "query_cost_ceiling", never charged past the shown rate
    And a page on an own decision model sends no route and no ceiling

  @unit
  Scenario: A routed run on long texts has room for every row an LLM reads in full
    Given a run whose question an LLM answers first
    And a ceiling rate that covers that LLM's input price
    When its texts are longer than the classifier's cut
    Then its ceiling counts each text as the LLM keeps it, never as the classifier would cut it
    And no row is skipped for want of room when each costs what its text and one answer cost
    # Not covered: a yes or no question a decision model passes on to an LLM. It counts at the
    # classifier's cut, so a run of long texts that passes many on can still skip rows.

  @unit
  Scenario: A routed run with no rows is created unrouted
    Given a run that routes whose statement matches no row
    When it is created
    Then it is created unrouted

  @unit
  Scenario: A free run whose ceiling does not fit is created unrouted
    Given a free organization and a run that routes
    When its ceiling at the markup does not fit what is left of the dollar, but its unrouted price does
    Then the estimate shows the unrouted price and the run is created and held unrouted
    And a run whose unrouted price does not fit either is refused as before
    And where no hosted classifier could judge it unrouted, the ceiling is the only price: it is shown, and refused when it does not fit

  @unit
  Scenario: A routed estimate's price is its maximum
    Given an estimate for a run that routes
    When it is read
    Then its price is the run's cost ceiling at the markup and it says the price is a maximum

  @unit
  Scenario: A routed run's estimate is its ceiling, and its price is the most it can cost
    Given a run that routes over a sample of its texts
    When it is estimated
    Then the ceiling is the judged tokens, the text once per question, at the ceiling rate, plus one row's worst case
    And more questions raise the maximum, not the typical charge
    And where the deployed prices name their own run ceiling, it is their token rate and their amount per question asked of each row

  @unit
  Scenario: A routed run of one row can hold its first send
    Given a run that routes over one row
    When it is estimated
    Then its ceiling is at least one row's worst case, so the row is judged and not skipped

  @unit
  Scenario: A run keeps the ceiling it was created with, page after page
    Given a run created with a ceiling
    When it plans and each page is judged
    Then every page intent carries the ceiling and what the run has spent, in nano-USD
    And a flag turned off meanwhile changes nothing

  @unit
  Scenario: An old requested event, state or intent reads as unrouted on the new code
    Given a requested event, a process state or a page intent written before routed runs
    When the new code reads it
    Then it reads as unrouted, and no routed field appears on anything it emits

  @unit
  Scenario: A new requested event read by an older pod is judged unrouted
    Given a requested event that carries a ceiling
    When an older pod reads it through its own schema
    Then the ceiling is dropped and the run is judged unrouted, charged less than its hold

  @unit
  Scenario: A routed run's page judges under what is left of its ceiling
    Given a page intent of a routed run
    When the page is judged
    Then every request carries the "search" route and a ceiling holding the run's ceiling less what it has spent

  @unit
  Scenario: A routed run on an own model or a table that no longer routes judges unrouted
    Given a page intent of a routed run
    When the project is now on an own decision model or the judge says the questions no longer route
    Then the page sends no route but still judges under what is left of the run's ceiling
    And a read that fails fails the page, so the intent retries
    And a page with nothing left of the ceiling skips its rows as the query cost ceiling

  @unit
  Scenario: A routed run's budget check is its exact spend at the markup
    Given a routed run that has spent part of its ceiling
    When the next page checks the free and gateway budgets
    Then each is asked with that spend at the markup, not its tokens priced again at the published rate

  @unit
  Scenario: A routed run with no room left skips its rows at the ceiling, not as failures
    Given a routed run whose ceiling is spent
    When a page is judged
    Then each row nothing was sent for is skipped as "query_cost_ceiling", never failed
    And the page is written and the run finishes and reports the skips

  @unit
  Scenario: A routed run never charges more than its hold, whatever the judge would spend
    Given a routed run whose judge would spend more than its ceiling across its pages
    When the run is driven page by page, each page given what is left of the ceiling
    Then the summed charge is at most the ceiling, so at most the hold, and the rows nothing could be sent for are skipped
    And a page judged late is given the ceiling less the run's spend, so the run and the page stay within it

  @unit
  Scenario: A send with no usage back uses up the run's ceiling on every later page
    Given a routed run whose send went out and came back with no usage, so nobody knows what it cost
    When its page is recorded and the next page is judged
    Then the next page is given the ceiling less what was billed and less that send's whole hold
    And what the send used up is kept apart from the spend, so the run is never billed for it

  @unit
  Scenario: A fallback page holds a long text at the size the classifier cuts it to
    Given a routed run's page that judges unrouted, and a text longer than the classifier takes
    When what is left of the ceiling covers the text as it is cut, but not its full size
    Then the row is judged, not skipped as the query cost ceiling

  @unit
  Scenario: A run is never charged more than the maximum its caller confirmed
    Given an estimate that showed a maximum price, which the caller sends back with the run
    When the selection has grown by the time the run is created
    Then the run's ceiling is the smaller of the fresh one and the one the confirmed maximum pays for
    And rows past it are skipped as "query_cost_ceiling"
    And a run sent with no confirmed maximum takes the fresh ceiling

  @unit
  Scenario: A confirmed run that can no longer be held to a maximum is refused
    Given a caller that sends a confirmed maximum
    When the run no longer routes, or its ceiling no longer fits a free dollar
    Then it is refused, never run unrouted with no ceiling

  @unit
  Scenario: A routed page retried after a failure bills once
    Given a routed page that failed before it was written
    When the page is delivered again
    Then only the attempt that completed reports a cost

  @unit
  Scenario: Failed attempts at a routed page count on the run's ceiling
    Given a routed page that was judged and paid for, then failed, once or more
    When the page is delivered again, and the next page after it
    Then each is given the ceiling less the run's spend and less what every failed attempt used up
    And the failed attempts and the recorded pages together are charged at most the ceiling

  @unit
  Scenario: A failed attempt is kept on the ceiling before it is billed
    Given a routed page that was judged and paid for, then failed
    When its failed attempt is recorded
    Then what it used up of the ceiling is kept first and its charge is written after
    So a process that dies in between never lets the run pass its maximum

  @unit
  Scenario: Failed attempts at a page held to its shown price count on that page alone
    Given a run created unrouted whose pages are each held to the price they were shown at
    When a page is judged again after a failed attempt
    Then only that page's ceiling is lower by what the attempt used up

  @unit
  Scenario: A failed page whose spend could not be kept is not judged again
    Given a routed page that was judged and then failed
    When what it used up of the ceiling cannot be kept
    Then the failed attempt is billed and the page is not retried, since the maximum could be passed

  @unit
  Scenario: A run's failed page attempts are kept for every process that judges it
    Given attempts recorded against a run's pages
    When any process reads them
    Then it reads one total per page, rounded up, and none for a run whose pages never failed
    And they expire a day after they were last read or added to, so never while the run is judged

  @unit
  Scenario: A routed run keeps the decision it was created with
    Given a routed run created while the routed flag was on
    When the flag is turned off before a later page
    Then the page judges routed from its intent alone, since a page never reads the flag

  @unit
  Scenario: A routed run never recalls an unrouted verdict, and an unrouted one never a routed
    Given a text a run kept a verdict for, routed or not
    When the same text is judged by a run of the other kind
    Then it is judged again, and each kind recalls only its own
