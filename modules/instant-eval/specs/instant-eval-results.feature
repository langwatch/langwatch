Feature: Every trace-linked Instant Evals result is kept, and recalled before judging

  As a customer asking the same question of the same traces again
  I want a verdict already given on that text, with that judge, to be reused
  So that a repeat ask, a rerun or a dashboard refresh pays only for what is new

  ADR-189, steps 2 to 4. Behind release_instant_eval_results, on by default: off, nothing reads
  or writes eval_results and every judgement is made as today.

  The shape:
  - The key is the tenant, the trace, the span (empty for a trace's text), a hash of the
    question, the judge model, a hash of the judged column and its text, and the key version.
  - Only a trace's or a span's text is kept. A thread's or a literal text is judged as today.
  - Recall reuses only judged rows: the latest by JudgedAt, then UpdatedAt, then SourceId.
    A recall adds no row; the misses the judge answered are written in one batch.
  - Each row names its source: ask (the query id), run (the run id), dashboard (the widget
    id) or monitor (the monitor id), and carries the project's trace retention.
  - A monitor's row keys on the trace alone and a hash of its mapped input, output and contexts,
    with judged column "monitor"; a thread-level monitor is not kept. The flag read and each
    eval_results call a monitor makes are bounded by 300 ms. The flag reuses the judge call's one
    organization lookup, so on LangWatch's judge the flag off adds no query, only the cached flag
    read.

  # ============================================================================
  # The key
  # ============================================================================

  @unit
  Scenario: The question hash ignores the column alias and spacing
    Given two calls asking the same question under different column names and spacing
    When their questions are hashed
    Then both hashes are the same
    And a different question or criteria hashes differently

  @unit
  Scenario: The input hash covers the judged column and its text
    Given the same text read by two extractions
    When their inputs are hashed
    Then the hashes differ
    And a changed text hashes differently

  @unit
  Scenario: A thread's or a literal text is not kept
    Given an eval over a conversation, and one over a plain column
    When the cell keys are read
    Then neither has a key

  @unit
  Scenario: A span's text is keyed by its span, a trace's by the trace alone
    Given a row naming a trace and a span
    When a span's text and a trace's text are keyed
    Then the span's key carries the span and the trace's key carries none

  @unit
  Scenario: A row with no trace, or a trace hydration could not find, is not kept
    Given a row that projects no TraceId
    And a row whose trace hydration could not find, so it carries no OccurredAt
    When the cell keys are read
    Then neither has a key

  @unit
  Scenario: A query that projects TraceId but not OccurredAt keeps its trace-level result
    Given a query that projects TraceId and an eval over its trace, but not OccurredAt
    When hydration reads the trace and its eval column is judged
    Then the judged row carries the trace's start time as its OccurredAt, so its result is kept
    And a time the query projected itself is kept as it was
    And the answer holds only the columns the query projected

  @unit
  Scenario: The judge model is the own decision model or LangWatch's judge
    Given a project on LangWatch's judge and one on its own decision model
    When the judge model is read
    Then the first records LangWatch's judge and the second its own model id

  @unit
  Scenario: A routed LangWatch judge records its route, an unrouted one the id it always had
    Given LangWatch's judge unrouted, and sent through the router on the search and llm_judge routes
    When the judge model is read
    Then the unrouted judge records LangWatch's judge id, so its kept rows still recall
    And each route records an id of its own

  # ============================================================================
  # Recall
  # ============================================================================

  @unit
  Scenario: A repeat question of the same trace text is recalled, not judged
    Given a judged row for a trace, a question, the judge and the text
    When the same question is asked of the same text with the same judge
    Then the stored verdict is answered without a judge call
    And no row is added

  @unit
  Scenario: A text no kept row answers is judged and kept in one batch
    Given no kept row for two traces
    When their question is asked
    Then both are judged
    And both verdicts are written in one insert, stamped with the key version and the retention

  @unit
  Scenario: Recall splits a unit and the budget is checked on what is left
    Given one text asked two questions, one already kept
    When it is judged
    Then the judge is asked only the missed question
    And the budget refuses only what is left to send

  @unit
  Scenario: Kept results are on by default, on LangWatch Cloud and self-hosted
    Given an install with no targeting rule for release_instant_eval_results
    When the flag is read for a project
    Then it is on, on LangWatch Cloud and on a self-hosted install

  @unit
  Scenario: With release_instant_eval_results off nothing is read or written
    Given a project without the flag
    When a trace's text is judged
    Then eval_results is neither read nor written
    And the judge is asked as today

  @unit
  Scenario: A failed or skipped row never stands in for a verdict
    Given a failed row and a skipped row for the same key
    When the question is asked again
    Then the text is judged again

  @unit
  Scenario: Several kept rows of one key give the latest, deterministically
    Given rows of one key judged at different times, and two judged in the same millisecond
    When the key is recalled
    Then the latest JudgedAt wins, then the latest UpdatedAt, then the greatest SourceId

  @unit
  Scenario: A changed judge model is not recalled
    Given a judged row written by another judge model
    When the question is asked with the project's current judge
    Then the text is judged again

  @unit
  Scenario: A query's routed and unrouted LangWatch judges never recall each other's verdicts
    Given a row a query kept on LangWatch's judge with the search router off
    When the router is turned on and the same question is asked of the same text
    Then the text is judged again on the search route and kept under the routed judge
    And with the router off again the unrouted row is recalled, not the routed one

  @unit
  Scenario: An answer whose route was dropped is delivered and never kept
    Given a routed query or run whose organization is kept on the hosted classifier before it is judged
    When the hosted classifier answers it
    Then the answer is delivered and no result is kept for it
    And the same question asked again on the route is judged again

  @unit
  Scenario: A query's route is decided before recall and keys it
    Given a project whose judged queries are routed
    When a query recalls its kept results
    Then the router is read first, and recall reads under the routed judge model

  @unit
  Scenario: A failed recall read judges every text instead
    Given a recall read that fails
    When a trace's text is judged
    Then the judge is asked as if nothing were kept

  @unit
  Scenario: A recall that cannot read its flag or judge model judges as if recall were off
    Given a release_instant_eval_results read that throws, or a judge model read that throws
    When a trace's text is recalled
    Then nothing is recalled and eval_results is not read
    And the ask or run is not failed

  @unit
  Scenario: A batch with recalled verdicts is delivered when the judge loses the rest
    Given one trace's text already kept and another's not
    And a judge that loses every text it is sent
    When the batch is judged
    Then the recalled verdict is delivered and the lost cell is null
    And the lost text is kept as a failed row

  @unit
  Scenario: A result that could not be kept is still delivered
    Given an insert into eval_results that fails
    When a trace's text is judged
    Then the verdict is still answered

  @unit
  Scenario: A result waits for a failed lookup of deleted traces and is then kept
    Given the record of deleted traces cannot be read the first time it is asked
    When a trace's text is judged
    Then the lookup is asked again and the result is kept
    And a result whose lookup keeps failing is not kept, and the failure is logged

  # ============================================================================
  # Each source
  # ============================================================================

  @unit
  Scenario: A quick eval() ask's results name the query
    Given a quick eval() asked from the workbench
    When its verdicts are kept
    Then each row's source is ask and its source id the query's own id

  @unit
  Scenario: A dashboard widget's results name the widget
    Given a dashboard widget that runs an eval()
    When its verdicts are kept
    Then each row's source is dashboard and its source id the widget's id

  @integration
  Scenario: A dashboard widget and its reload reuse what a search ask kept
    Given a search ask judged one trace's text and kept it in ClickHouse
    When a dashboard widget asks the same question of that trace and a new one, on a larger page
    Then only the new trace is judged, and spend is recorded for it alone
    And a reload of the widget judges and records nothing, and answers the same verdicts
    And a trace the judge skipped is sent again on the reload, never answered from its kept row

  @unit
  Scenario: A run keeps every verdict it delivers in its own judgements
    Given a run page of two traces, one already kept
    When the page is judged
    Then only the other trace is sent to the judge
    And the run's own judgements hold both verdicts
    And the kept row of the judged trace names the run

  # ============================================================================
  # The trace's drawer (ADR-189 step 3)
  # ============================================================================

  @unit
  Scenario: A trace's results are the latest per span, question and judged column
    Given kept rows on one trace for two judged columns, a span, and two judge models
    When the trace's results are read
    Then each span, question and judged column answers its latest judged row, newest first
    And each names its question, source, source id, judge model and judged time

  @unit
  Scenario: A failed or skipped result shows only where no judged one exists
    Given a judged row and a newer failed row for one cell, and only a skipped row for another
    When the trace's results are read
    Then the first cell answers its judged row and the second its skipped row

  @unit
  Scenario: A monitor's results are left out of the trace's read
    Given a row a monitor wrote on the trace
    When the trace's results are read
    Then it is not answered, because the trace shows it from evaluation_runs

  @unit
  Scenario: With release_instant_eval_results off a trace's read reads nothing
    Given a project without the flag
    When its trace's results are read
    Then the answer is empty and eval_results is not read

  @unit
  Scenario: A trace's read spans at most seven days from the trace's start
    Given a trace's results read asked over a window far wider than seven days
    When the trace's results are read
    Then eval_results is read over seven days from the trace's start, padded as recall's is
    And a row kept past that is not answered

  @integration
  Scenario: A trace's kept results are read from ClickHouse by the trace
    Given judged, failed, skipped, monitor and retired-key rows on one trace in eval_results
    When the trace is read
    Then each cell answers its latest judged row, else its latest failed or skipped one
    And no monitor row and no row of another key version is answered

  # ============================================================================
  # Monitors on the Instant Evals judge (ADR-189 step 4)
  # ============================================================================

  @unit
  Scenario: A monitor's judgment is kept as a monitor row on its trace
    Given a monitor's judge answered a trace
    When its judgment is kept
    Then one judged row is written on the trace alone, judged column monitor
    And its source is monitor and its source id the monitor's id

  @unit
  Scenario: A monitor's kept judgment is recalled by its trace, question, judge and texts
    Given a kept monitor judgment
    When the same trace, question, judge model and mapped texts are asked again
    Then the kept verdict is answered under the question asked now

  @unit
  Scenario: A monitor's recall key changes when a variable its prompt names changes
    Given a kept monitor judgment whose prompt names {{conversation}}
    When the same trace is asked again with a different conversation
    Then the kept verdict is not recalled and the trace is judged again

  @unit
  Scenario: With release_instant_eval_results off a monitor's judgment is neither read nor written
    Given a project without the flag
    When a monitor's judgment is recalled and kept
    Then the recall is empty, and eval_results is neither read nor written

  @unit
  Scenario: A monitor with release_instant_eval_results off makes no eval_results call
    Given a monitor whose judge is on Instant Evals, in a project without the flag
    When the monitor evaluates a trace
    Then instant-eval is asked nothing
    And the monitor reports exactly what it reports today

  @unit
  Scenario: A monitor's repeat judgment of a trace is recalled, not judged
    Given a monitor that already judged a trace
    When it evaluates the same trace again with the same question and judge
    Then the kept verdict is reported in today's shape without a judge call
    And no cost row is written for it

  @unit
  Scenario: A monitor's kept verdict for a text it shortened says so, as the first result did
    Given a monitor that already judged a trace whose mapped text was cut before the judge read it
    When it evaluates the same trace again with the same question and judge
    Then the kept verdict's details say the input was shortened, with the same sizes as the first
    And the judge result it is reported from carries the size before and after in its raw response, as original_tokens and fitted_tokens
    And a kept verdict for a text that fitted whole carries no such notice

  # The kept row holds the verdict's own columns only, so a kept verdict tells the cut the evaluation
  # makes to the same text now: never the judge's own cut, and a verdict first judged with extra
  # questions, which leave less room, tells the larger size the verdict question alone fits.
  @unit
  Scenario: A kept verdict tells only the cut made before the judge was called
    Given a monitor whose first judgment was shortened by the judge itself, after a cut of its own
    When it evaluates the same trace again with the same question and judge
    Then the kept verdict's details carry the sizes of the evaluation's own cut only

  @unit
  Scenario: A monitor's missed judgment is judged, then kept under the monitor
    Given a monitor that never judged a trace
    When it evaluates the trace
    Then the judge is asked once
    And the answer is kept under the monitor's id

  @unit
  Scenario: A monitor's routed and unrouted LangWatch judges never recall each other's verdicts
    Given a monitor on LangWatch Evals (preview) that judged a trace with the judge router off
    When the router is turned on and it evaluates the same trace
    Then the trace is judged again on the llm_judge route and kept under the routed judge
    And with the router off again the unrouted verdict is recalled without a judge call

  @unit
  Scenario: A monitor's routing is decided before recall and keys it
    Given a monitor on LangWatch Evals (preview) with the judge router on
    When it evaluates a trace
    Then the router flag is read before the kept-results flag
    And recall reads under the routed judge model

  @unit
  Scenario: A monitor's recall that times out is judged as today
    Given a recall from eval_results that does not answer within its timeout
    When the monitor evaluates a trace
    Then the trace is judged and its verdict reported

  @unit
  Scenario: A monitor's result is delivered when keeping it fails
    Given a write to eval_results that fails
    When the monitor evaluates a trace
    Then the judged verdict and its cost are still reported

  @unit
  Scenario: A monitor's judge call looks up its organization once for every flag it reads
    Given a monitor on LangWatch's judge, whose router reads its own flags
    When it evaluates a trace with release_instant_eval_results on
    Then the router and kept-results flags are read from one organization lookup

  @unit
  Scenario: A monitor whose flag read times out is judged as today
    Given a release_instant_eval_results read that does not answer within the timeout
    When the monitor evaluates a trace
    Then it is judged and reported as today, and instant-eval is asked nothing

  @unit
  Scenario: A thread-level monitor's judge call never reads or writes eval_results
    Given a monitor that judges a thread's conversation
    When its judge call is recalled
    Then it is not kept, and neither the flag nor instant-eval is asked

  @unit
  Scenario: A guardrail's judge call never reads or writes eval_results
    Given a guardrail monitor whose judge is on Instant Evals
    When it evaluates a trace
    Then it is judged as today, and neither the flag nor instant-eval is asked

  @unit
  Scenario: A monitor's judge call with no trace id never reads or writes eval_results
    Given a trace read back with no trace id
    When the monitor evaluates it
    Then it is judged as today, and neither the flag nor instant-eval is asked

  # ============================================================================
  # Storage
  # ============================================================================

  @unit
  Scenario: One insert spans at most ninety trace weeks
    Given results on traces from more than ninety different weeks
    When they are written
    Then they are split into inserts of at most ninety weeks each

  @integration
  Scenario: Kept results are recalled from ClickHouse by their key
    Given judged, failed and other-tenant rows in eval_results
    When a key is recalled
    Then only the tenant's latest judged row of that key is answered
    And only judged rows are counted as judged results

  @integration
  Scenario: Recall reads the copy of eval_results sorted by question
    Given a tenant with many traces judged on several questions, written to eval_results
    When one question is recalled over traces spread across the tenant
    Then every verdict is answered from eval_results_by_question, which a view fills on each insert
    And the read's primary key leads with the tenant, the question and the judge model

  @integration
  Scenario: A text judged before the copy existed is recalled before the fill step finishes
    Given a text judged before eval_results_by_question existed, kept only in eval_results
    And the ClickHouse server is not marked filled yet
    When a query asks of the same text again
    Then recall reads the keys the copy misses from eval_results
    And the text is not sent to the judge and no spend is recorded

  @integration
  Scenario: A text judged before the copy existed is recalled from the copy once filled
    Given a text judged before eval_results_by_question existed
    When the instant-eval:fill-eval-results-by-question step has run and marked the server filled
    Then recall reads eval_results_by_question alone and still finds the verdict
    And the text is not sent to the judge and no spend is recorded

  @unit
  Scenario: The results fill copies the older results and marks the server filled
    Given eval_results rows written before the copy's view
    When the instant-eval:fill-eval-results-by-question step runs
    Then the copy holds them, partition by partition, newest first, and the source keeps them
    And the ClickHouse server carries the filled mark, which belongs to no tenant

  @unit
  Scenario: A results partition too large to copy at once is copied in halves
    Given a partition whose copy fails for memory or time
    When the fill copies it
    Then it copies the partition again in twice as many hash slices of its traces, until each fits
    And a failure of any other kind is retried with a back-off, then fails the server

  @unit
  Scenario: A resumed results fill skips the partitions it already copied
    Given a fill that saved its progress part-way through a server
    When the step runs again
    Then it copies only the partitions it had not copied, then marks the server
    And a server already marked is not copied again

  @unit
  Scenario: A server whose results fill fails is retried without holding back the others
    Given two ClickHouse servers, the first of which fails
    When the fill runs
    Then the second is copied and marked
    And the step fails, naming the first, so the runner retries it

  @unit
  Scenario: A dry run of the results fill copies nothing and counts the partitions left
    When the step runs as a dry run
    Then nothing is copied or marked
    And it reports how many partitions are left to copy

  @unit @integration
  Scenario: A trace erased while the results fill copies is gone from the copy once marked
    Given a fill that copied a trace's results
    And the trace was erased from eval_results alone, as the previous release erases
    When the fill finishes the server
    Then it deletes from the copy every trace deleted forever since the copy existed, then marks the server filled
    And a server already marked is still swept, and the same trace id of another tenant stays

  @unit @integration
  Scenario: A retention the previous release restamped reaches the copy
    Given a tenant whose results are in the copy
    And the previous release restamped that tenant's retention in eval_results alone
    When the fill runs, on a server already marked or not
    Then the copy's live rows of that tenant carry the retention eval_results holds
    And rows past their retention are never given a longer one
