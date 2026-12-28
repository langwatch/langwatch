Feature: Evaluation service boundary

  @unit
  Scenario: Evaluation execution is delegated through one capability
    Given a valid trace evaluation command
    When the Evaluation service executes it
    Then it validates workflow scope through the Workflow service when needed
    And delegates trace and evaluator execution to the injected execution port

  @unit
  Scenario: Evaluation runs use private ClickHouse persistence
    Given an evaluation run value
    When the Evaluation service upserts it
    Then it validates the Zod 4 run contract
    And writes through its private repository

  @unit
  Scenario: Per-trace evaluation reads use the same capability
    Given evaluation cards need deferred inputs
    When the Evaluation service reads them
    Then it uses its private repository
    And durable input markers are resolved before the value leaves the service

  @unit
  Scenario: Monitor performance uses the same capability
    Given monitors need current and previous evaluation performance
    When the Evaluation service reads their performance
    Then it uses its private performance read model
    And it chooses score or pass-rate based on each monitor's guardrail mode

  @unit
  Scenario: Missing evaluation runs throw a domain error
    Given no run exists for an evaluation id
    When a caller requests that run
    Then EvaluationNotFoundError is thrown

  @unit
  Scenario: An installed evaluation module runs an evaluator over data it is handed
    Given a process that installs the evaluation feature
    When a caller runs an evaluator over data it holds, with no trace behind it
    Then the evaluator runtime answers with the evaluator's result
    And the call is never refused for want of a composed runtime

  @unit
  Scenario: An installed evaluation module warms the evaluator runtime through the studio engine
    Given a process that installs the evaluation feature
    When the experiment workbench asks it to warm up 3 evaluator runtime instances
    Then the workflow module is posted 3 "is_alive" studio events for that project
    And the answer reports success for 3 instances

  @unit
  Scenario: An installed evaluation module re-scores a stored trace through the caller's protections
    Given a process that installs the evaluation feature
    When a signed-in user re-runs an evaluator on one stored trace
    Then the trace is read through that user's own read-time protections
    And the call is never refused for want of a composed trace evaluation runtime

  @unit
  Scenario: API and workers share the same service
    Given the process has composed one Evaluation service
    When an API handler or worker reads a run
    Then both use the same service capability
    And neither constructs ClickHouse or execution dependencies per request

  @unit
  Scenario: The evaluation transport moves without changing who may call it
    Given the evaluation procedures are owned by the Evaluation package
    When the process mounts them on its own tRPC root
    Then the browser calls the same procedure names as before
    And every procedure declares the same access decision it declared before

  @unit
  Scenario: An evaluator run reports its duration and its outcome
    Given a process composed the evaluator runtime's telemetry
    When an evaluation finishes
    Then its duration is recorded against the evaluator that produced it
    And its outcome is counted apart from the other outcomes

  @unit
  Scenario: Every request to langevals is counted by kind and evaluator
    Given a process that sent no request to langevals yet reports 0 for each kind and evaluator
    When an evaluation, a retry of it and a topic clustering page are sent
    Then "langevals_requests" goes up by two for the evaluation under its evaluator
    And by one for the topic clustering
    And an evaluator type outside the catalogue is counted as "other"
    And a request refused as too large, or skipped for want of an address, is not counted

  @unit
  Scenario: The evaluator inventory names what this install and this project lack
    Given an organization that may not run PII detection and a project with no Azure Safety provider
    When a caller lists the evaluators
    Then each Azure evaluator names both Azure credentials as missing
    And PII detection says what it needs, apart from being unconfigured
    And every other evaluator's missing variables come from this install's environment

  @unit
  Scenario: A re-scored trace is reported onto the pipeline every other verdict travels on
    Given a caller re-scores one stored trace with one evaluator
    When the evaluator answers
    Then the result reaches the caller
    And the run is attributed to the caller
    And the verdict is reported against the project's tenant
    And a pipeline that refuses the report still lets the caller have the result

  @unit
  Scenario: A warm-up is a nudge rather than a health check
    Given a caller warms the evaluator runtime for a project
    When every probe fails
    Then the caller is still told how many were sent

  @unit
  Scenario: The memory and Postgres evaluation cost ledgers answer alike
    Given one evaluation run's cost written under its own idempotency key
    When the same run is recorded again
    Then the second write is refused rather than billing the project twice
    And a row belonging to another project is never read back for this one

  @unit
  Scenario: A public evaluate call writes its cost to the ledger
    Given an evaluate call whose evaluator reported a cost
    When the cost is recorded
    Then the ledger holds one entry under the id the call chose, inside its project only

  # An edge proxy closes a request that sends nothing for 100 seconds, so a judge
  # that needs longer reached the caller as a 524 and the row got no grade.
  @integration
  Scenario: An evaluate caller behind a proxy can ask for the answer as an event stream
    Given an evaluate call that sends Accept text/event-stream
    When the evaluator runs
    Then the answer is an event stream that the framework keeps alive while it waits
    And its one result event carries the status and the JSON body the plain call would answer
    And a failure after the stream opened is written into that event without internal detail

  # The verdict was answered 200 even when its reported event could not be sent,
  # so a result the caller saw was never stored.
  @integration
  Scenario: An evaluate call whose verdict cannot be recorded answers a retryable 503
    Given an evaluate call whose evaluator ran
    And the event pipeline refuses the verdict
    When the call is answered
    Then the answer is 503, marked retryable
    And the caller is not told the evaluation succeeded

  # A judge whose provider key had expired answered with the provider's own exception,
  # which can quote part of the key, and a guardrail caller saw it verbatim.
  @integration
  Scenario: A guardrail call whose judge key is rejected names the failure and echoes no key
    Given an evaluator whose judge provider rejects its API key
    When it is called through an evaluate or guardrail door, as an error result or a thrown error
    Then the answer is 200 with status "error" and kind "evaluator_credential_invalid"
    And it carries a hint pointing at the model provider settings
    And neither the answer nor the recorded evaluation holds any part of the key
    And a guardrail call still answers passed true, as the guardrail door documents

  @unit
  Scenario: An evaluator failure message never carries key text
    Given an evaluator error message that quotes a provider key, a bearer token or a labelled secret
    When it is made safe for a caller
    Then every key-shaped string is replaced with "[redacted]"
    And the message reads as one named kind: credential invalid, timeout, rate limited, content filtered, provider unavailable or evaluator error
    And a result returned to "Try it out", a skip's reason, a traceback and an error written to the logs hold none of the key either

  @unit
  Scenario: An online evaluation error is stored with its hint and no key text
    Given an online evaluation whose judge provider rejects its API key
    When the run's result is reported, a failed attempt is recorded, or a stored run is folded
    Then the stored error, details and traceback hold no part of the key
    And the error our judge reports starts with the hint pointing at the model provider settings
    And an error folded from a stored or SDK-reported event keeps its own words, with no key text
    And every reader of the run shows that same text: the trace drawer, monitor auto-pause and triggers

  @integration
  Scenario: Stored evaluator errors written before the fix are redacted by a background step
    Given stored evaluation runs whose error quotes part of a provider key
    And a run whose judge explanation mentions a token count
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then each leaked run gets a newer version whose error texts read "[redacted]" in place of the key
    And its other columns, retention included, are copied unchanged
    And the judge explanation of a run that did not error is left as it is
    And a dry run writes nothing, and a second run rewrites nothing

  @integration
  Scenario: The stored-error cleanup reaches tenants on a private ClickHouse instance
    Given a leaked evaluation run on the shared instance
    And a leaked evaluation run of an organization routed to its own private instance
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then both runs read "[redacted]" in place of the key, each on its own instance

  @integration
  Scenario: The stored-error cleanup passes a tenant whose project is gone
    Given a leaked evaluation run of a tenant whose project no longer exists, so no ClickHouse route reaches it
    And a leaked evaluation run of a tenant that still exists
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the step finishes, counting and naming the unreachable tenant as skipped
    And the reachable tenant's run reads "[redacted]" in place of the key

  @integration
  Scenario: A page of the stored-error cleanup reads one week from where the last page stopped
    Given a project with evaluation runs in several weeks, each week far larger than a page
    When the background step "evaluation:redact-stored-evaluator-errors" reads the page after a key in the middle of a week
    Then ClickHouse reads a small part of that week, and nothing of the other weeks
    And page after page, every evaluation run of every week is read once

  @integration
  Scenario: The stored-error cleanup redacts a run's newest version in each week it is stored in
    Given a leaked evaluation run stored in two weeks, a newer version in the later one
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the newest version of each week reads "[redacted]" in place of the key
    And a version whose copy would tie with another week's version is left as it is and counted as kept

  @unit
  Scenario: The stored-error cleanup resumes in the week it stopped in
    Given a checkpoint naming a tenant, a week and the last key swept in it
    When the step runs again from its checkpoint
    Then it sweeps the rest of that week and the tenant's later weeks, and nothing before them

  @unit
  Scenario: A cleanup half done by an older release sweeps its current tenant again
    Given a checkpoint of an older release, naming a tenant and a key but no week
    When the step runs again from its checkpoint
    Then that tenant is swept from its first week, and rows already redacted are not rewritten
    And the tenants finished before it are not swept again

  @unit
  Scenario: The stored-error cleanup reports the rows it kept per project
    Given leaked runs of several projects that no newer version can replace
    When the cleanup finishes, or fails at a later row
    Then it logs each project's id and how many of its rows it kept, with no row key or text
    And its checkpoint holds the same counts, for at most 100 projects

  @integration
  Scenario: The stored-error cleanup passes a run already past its retention
    Given a leaked evaluation run past its retention that ClickHouse has not deleted yet, so it stores no newer version of it
    And a leaked evaluation run still within its retention
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the expired run is left for retention to delete and counted as kept
    And the other run reads "[redacted]" in place of the key

  @unit
  Scenario: The stored-error task runs the cleanup again for the named projects only
    Given the background step has finished, and two projects still hold a leaked run
    When an operator runs a module's "redact-stored-errors" task for one of them, without --apply and then with it
    Then the first run writes nothing, and the second rewrites that project's run and no other
    And each run logs the project's rewritten and kept counts, and a further run rewrites nothing

  @unit
  Scenario: The stored-error task refuses to start without a project it knows
    When an operator runs the task without a project id, with an unknown option, or with an unknown project among others
    Then the task refuses before it reads or writes a row

  @unit
  Scenario: The stored-error task ends a failed project's erasure check and names no row
    Given a project whose rewrite fails after some rows of a trace erased meanwhile were written
    When an operator runs the task with --apply for it and another project
    Then the erased trace's rows are deleted, and the other project is still cleaned
    And the task fails naming the project, with no row key or error text in its message or log

  @unit
  Scenario: The stored-error task tries an erasure check again until it runs
    Given the lookup of erased traces fails after the task rewrote a row, and answers a little later
    When an operator runs the task with --apply for the project
    Then the task waits and tries the lookup again, and deletes the row of a trace erased meanwhile

  @unit
  Scenario: The stored-error task names the traces of an erasure check it could not run
    Given the lookup of erased traces keeps failing after the task rewrote some rows
    When an operator runs the task with --apply for the project
    Then the task gives up after about four minutes and fails
    And the project's line names the traces that were not checked, and no row key or error text

  @integration
  Scenario: The stored-error task rewrites a run kept before its retention was raised
    Given a leaked evaluation run the background step kept because it was past its retention
    And its retention was raised before ClickHouse deleted it
    When an operator runs the "evaluation-redact-stored-errors" task for the project
    Then without --apply it stays as it was, and with --apply it reads "[redacted]" in place of the key
    And running the task again changes nothing

  @unit
  Scenario: The stored-error task says why it keeps each row
    Given a project with a leaked row past its retention, one on its week's edge, one another week's version ties with, and one a copy can replace
    When an operator runs the task without --apply
    Then it answers one row to rewrite and one kept for each reason, with their weeks, and writes nothing
    And no row key or error text is in its answer

  @unit
  Scenario: The stored-error task deletes expired rows only when told to, for one project
    Given two projects that each hold a leaked row past its retention
    When an operator runs the task without an option, with --apply, and with --delete-expired for one of them
    Then only --delete-expired deletes, only that project's row, and it answers the counts before and after
    And --delete-expired with two projects, with --apply or without a project is refused before a row is read

  @unit
  Scenario: The stored-error task deletes no row that is still within its retention
    Given a leaked row past its retention whose earlier version is not, and a leaked row on its week's edge within its retention
    When an operator runs the task with --delete-expired
    Then both rows stay
    And the first is counted as kept for its retention, and as not to be deleted

  @unit
  Scenario: The stored-error task deletes only the versions it read
    Given a leaked row past its retention
    And a newer version of it without a key, stored after the task read its texts
    When an operator runs the task with --delete-expired
    Then no version of the row is deleted

  @unit
  Scenario: The stored-error task sends one delete per week and waits for each
    Given expired leaked rows over several pages of one week, and others in later weeks
    When an operator runs the task with --delete-expired
    Then each week's rows go in one delete, or in several when they hold over 500 versions
    And a delete ClickHouse still runs is asked for again after the wait it names, and not sent twice

  @unit
  Scenario: A failed delete of expired rows reports the rows already deleted
    Given expired leaked rows in two weeks, and a second delete that fails
    When an operator runs the task with --delete-expired
    Then it fails, and its line has the rows of the first delete and the counts of what is left

  @unit
  Scenario: The stored-error task deletes a row no copy could replace only when a clean one exists
    Given expired leaked rows no copy can replace in place: one with a newer version without a key, one whose newer version holds a key too, and one with none
    When an operator runs the task with --delete-expired
    Then only the row with the clean newer version is deleted

  @integration
  Scenario: The stored-error task deletes a run past its retention from ClickHouse
    Given a leaked evaluation run past its retention and others within it
    When an operator runs the "evaluation-redact-stored-errors" task with --delete-expired for the project
    Then ClickHouse holds no version of the expired run, and every other run as it was

  @integration
  Scenario: Deleting an expired version of a run leaves its retained version
    Given one run with an expired version and one within its retention, stored in the same week
    When the task's delete names both
    Then only the expired version is gone

  @unit
  Scenario: Projects whose stored errors still hold a key are listed with counts only
    Given a project with leaked rows, one whose rows are clean, and one no ClickHouse route reaches
    When the module lists the leftovers of its stored errors
    Then it answers the first with its counts and the last as not reachable, and leaves the clean one out
    And a project with more pages than one answer reads is answered as not complete

  @unit
  Scenario: A listing of stored-error leftovers counts only pages with rows towards its limit
    Given a project whose only leaked row is in its fortieth week
    When the module lists the leftovers of its stored errors
    Then the row is counted and the project is answered as complete
    And no page is read once the limit is reached

  @unit
  Scenario: A listing of stored-error leftovers finds its projects once and stops when its time is up
    Given many projects whose rows are clean and one with a leaked row after them
    When the module lists the leftovers of its stored errors
    Then one call passes the clean ones and answers the last
    And a call that runs out of time answers what it has, with the project to read on from

  @integration
  Scenario: A run the stored-error cleanup kept still opens and lists
    Given a leaked evaluation run past its retention that ClickHouse has not deleted yet
    When the background step "evaluation:redact-stored-evaluator-errors" has finished and kept it
    Then the run opens by its id and is listed on its trace, with the error text as it was stored

  @integration
  Scenario: The stored-error cleanup's newer version keeps every other column of the row
    Given a leaked evaluation run with every column filled
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the run's newer version differs from it only in its error texts and its version

  @integration
  Scenario: The stored-error cleanup rewrites an error text larger than a request URL may carry
    Given a leaked evaluation run whose error text is over a megabyte long
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the run gets a newer version with "[redacted]" in place of the key and the rest of the text unchanged

  @integration
  Scenario: A run erased while the cleanup rewrites it stays erased
    Given a leaked evaluation run of a trace
    And the trace is erased while the cleanup inserts the run's newer version, so the delete misses it
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the cleanup finds the trace erased once the page is written, and deletes the run
    And no row of that run is left

  @unit
  Scenario: A cleanup run that fails while writing a page still checks that page for erased traces
    Given a page of leaked runs, one of a trace erased while the cleanup writes it
    And the run fails after writing that run's newer version
    When the step runs again from its checkpoint
    Then the cleanup finds the trace erased and deletes the run

  @unit
  Scenario: A cleanup run that fails partway through a page counts the rows it wrote, on retry
    Given a page of leaked runs whose second rewrite fails after the first was written
    When the step runs again from its checkpoint
    Then the report counts both runs as rewritten

  @unit
  Scenario: The stored-error cleanup keeps the erasure check of a tenant it passes
    Given a page written for a tenant whose erasure check is pending
    And no ClickHouse route reaches that tenant any more
    When the background step "evaluation:redact-stored-evaluator-errors" runs
    Then the tenant is counted and named as skipped, and its erasure check is kept
    And the step fails with "stored_error_erasure_checks_owed" so it stays retryable
    And a later run whose route reaches the tenant again runs the check and finishes

  @unit
  Scenario: The Test button shows an evaluator error with its hint and no key text
    Given an unsaved online evaluation whose judge provider rejects its API key
    When the Test button judges a trace
    Then the trace's row shows the hint and no part of the key

  @integration
  Scenario: A cost that cannot be recorded is the platform's failure, not the provider's
    Given an evaluate call whose evaluator ran and reported a cost
    And the cost cannot be written
    When the call is answered
    Then the error result has kind "evaluator_error", never a provider hint
    And the cause is logged at error

  @integration
  Scenario: An evaluator error with no details still answers its error result
    Given an evaluator that answers status "error" with no details
    When an evaluate door runs it
    Then the answer is 200 with the error result and kind "evaluator_error"
    And the evaluator ran once, not retried as a timeout

  @integration
  Scenario: An evaluator that throws a plain object answers its message, not Internal error
    Given an evaluator that throws an object carrying a message
    When an evaluate door runs it
    Then the error result carries that message and the failure kind it reads as

  @integration
  Scenario: Settings the evaluator refuses answer 400 and log a warning, not an error
    Given an evaluate call whose settings the evaluator's schema refuses
    When an evaluate door receives it
    Then it answers 400 naming the settings
    And the refusal is logged as a warning, raising no production alert
    And the evaluator is not run

  @unit
  Scenario: An evaluate call outside a trace still records its cost
    Given an evaluate call from an experiment workbench, which names no trace
    When the evaluator's cost is recorded
    Then the entry is written without a trace id rather than failing the evaluation

  @unit
  Scenario: An evaluate call reads the monitor it names by slug from the monitor module
    Given a process that installs the evaluation feature beside a monitor owner
    When an evaluate call names a monitor slug the project holds
    Then the monitor's id, name, check type, settings and enabled flag come back
    And a slug the project does not hold answers no monitor rather than an error

  @unit
  Scenario: An evaluate call by monitor slug runs the labelled or latest evaluator version
    Given a monitor that runs a saved evaluator, pinned to the label "production" or following its latest version
    And that version's engine and settings differ from the monitor row
    When an evaluate call names that monitor by slug
    Then the engine, settings and version number of that version come back, not the monitor row's
    And a monitor with no saved evaluator answers its own check type and settings

  @integration
  Scenario: A guardrail call by monitor slug still runs after the monitor is switched off and on
    Given a guardrail call that names a monitor by the slug its creation gave it
    When the monitor is disabled and enabled again
    Then the same call still runs that monitor's evaluator

  @unit
  Scenario: An evaluate call by monitor slug still answers when the settings-recovery flag cannot be read
    Given a monitor that runs a saved evaluator
    And the settings-recovery rollback flag cannot be read
    When an evaluate call names that monitor by slug
    Then the monitor comes back with settings recovery left active

  @unit
  Scenario: An evaluate call resolves a saved evaluator through the evaluator module
    Given a process that installs the evaluation feature beside an evaluator owner
    When an evaluate call names a saved evaluator by slug or id
    Then the evaluator's check type, settings, name, id and required fields come back
    And an evaluator the project does not hold is refused with the owner's own code

  @unit
  Scenario: An evaluate call reads the project's custom evaluators from the workflow module
    Given a process that installs the evaluation feature beside a workflow owner
    When an evaluate call names a custom/<workflowId> evaluator
    Then the project's evaluator workflows come back, each carrying only its published version

  @unit
  Scenario: A dataset evaluation reads its dataset and writes its rows through the dataset module
    Given a process that installs the evaluation feature beside a dataset owner
    When a dataset evaluation names a dataset slug and scores an entry
    Then the dataset's id comes back, and a slug the project does not hold answers no dataset
    And the scored entry is written as a batch-evaluation row by the dataset owner

  @unit
  Scenario: An evaluate call reads the project's default models from the cascade
    Given a process that installs the evaluation feature beside a model provider owner
    When an evaluate call asks for the model a feature resolves to
    Then the cascade's model comes back, and nothing when the cascade sets none

  @unit
  Scenario: An installed evaluation module reads back the runs it wrote
    Given a process that installs the evaluation module over its repositories
    When a run is upserted for a trace
    Then the run reads back by its id, by its trace and among the trace's evaluations
    And a run the tenant never wrote is refused as not found

  @unit
  Scenario: The live tier reads run history through the process's routing ClickHouse
    Given the live evaluation repositories over the process's ClickHouse member
    When a run is looked up for a tenant
    Then every statement names that tenant and carries only settings the member accepts

  # The ClickHouse run read owns the floor: the tenant's retention plus two days' margin, as on main.
  # The memory tier has no partitions to prune and no TTL, so it does not floor.
  @unit
  Scenario: A run lookup without a scheduled time stops at the tenant's retention horizon
    Given the live run read over a tenant's retention from data retention
    When a run is looked up without its scheduled time
    Then the fallback scan starts at the tenant's retention plus two days' margin, not the platform default

  @unit
  Scenario: A run lookup whose tenant retention cannot be read stops at the platform default
    Given data retention refuses to answer a tenant's retention
    When a run is looked up without its scheduled time
    Then the fallback scan starts at the platform default plus the margin, bounded rather than unbounded

  @unit
  Scenario: An evaluation report travels on the pipeline's own sender
    Given an installed evaluation module whose evaluation_processing senders are connected
    When an evaluation is reported
    Then the report is sent once through the reportEvaluation sender

  @unit
  Scenario: An evaluation report refuses by name before the pipeline is connected
    Given an installed evaluation module whose evaluation_processing senders are not connected
    When an evaluation is reported
    Then the report is refused naming the missing reportEvaluation sender

  @unit
  Scenario: Evaluation's fold stores stamp the platform default retention read at write time
    Given evaluation's fold stores built over the platform default retention
    When a run and its analytics fold are written for a tenant with no override
    Then each row carries the default read at that write, and building the stores reads nothing

  @unit
  Scenario: A trigger's evaluation filter matches a processed verdict of the named evaluator
    Given a trace whose evaluator run passed
    When a trigger filtering on that evaluator passing is matched against the trace's runs
    Then the filter matches

  @unit
  Scenario: A verdict on an errored run never satisfies a trigger's evaluation filter
    Given a trace whose evaluator run errored with a failing verdict
    When a trigger filtering on that evaluator failing is matched against the trace's runs
    Then the filter does not match

  @unit
  Scenario: A keyed evaluation filter fails when its evaluator has no run on the trace
    Given a trace with a run for one of two evaluators a trigger names
    When the trigger's evaluation filters are matched against the trace's runs
    Then the filter does not match

  @unit
  Scenario: Topic clustering sends nothing when the deployment names no langevals endpoint
    Given a deployment with no langevals endpoint configured
    When topic clustering asks evaluation for a batch clustering
    Then the answer is not configured
    And nothing is posted to langevals

  @unit
  Scenario: Topic clustering posts a batch to langevals and returns its checked answer
    Given a deployment with a langevals endpoint
    When topic clustering asks evaluation for a batch clustering
    Then the params are posted to the batch clustering route as a topic clustering batch call
    And the answer carries the topics langevals returned

  @unit
  Scenario: A langevals clustering failure is refused with its status and body
    Given langevals answers a clustering call with a server error
    When topic clustering asks evaluation for an incremental clustering
    Then it is refused naming the incremental clustering, the status text and the body

  @unit
  Scenario: A langevals clustering refusal keeps its status and failure code
    Given langevals refuses a clustering call with a failure code in its error detail
    When topic clustering asks evaluation for a batch clustering
    Then the refusal carries the HTTP status and that failure code

  @unit
  Scenario: A clustering call aborted by its caller does not reach langevals
    Given topic clustering's deadline has already fired
    When it asks evaluation for a batch clustering
    Then the call rejects with the abort and nothing is posted

  @unit
  Scenario: An evaluator result whose unset fields langevals sends as null is accepted as sent
    Given langevals answers an evaluation with a processed result whose label and cost are null
    When an evaluator is run over the data
    Then the result carries its score, passed and details
    And its label and cost are null

  @unit
  Scenario: A skipped evaluator result whose unset fields langevals sends as null is accepted as sent
    Given langevals answers an evaluation with a skipped result whose cost is null
    When an evaluator is run over the data
    Then the result is skipped with its details and a null cost

  @unit
  Scenario: An evaluator's declared extra fields reach langevals as sent
    Given a comparison evaluator run over data carrying its candidates and a field it does not declare
    When the evaluator is run over the data
    Then langevals receives the candidates and the row index as sent
    And the undeclared field is not sent

  @unit
  Scenario: A langevals answer that is not an evaluation result fails the run naming the evaluator
    Given langevals answers an evaluation with a result whose score is not a number
    When an evaluator is run over the data
    Then the run fails with an evaluator execution error for an unexpected response
    And the failure names the evaluator and carries the validation issues as its reason

  @unit
  Scenario: A tenantless PII batch over the staging threshold posts inline
    Given a deployment that stages langevals payloads over a threshold
    When a PII batch that names no project and is over the threshold is posted
    Then it is posted inline and nothing is staged

  @unit
  Scenario: A trace's online evaluation is queued with the trace trigger's dedup
    Given evaluation_processing's senders are connected
    When trace queues an evaluation for a trace-level monitor
    Then executeEvaluation is sent keeping the command's delay, deduplicated per trace and evaluator for six minutes past dispatch

  @unit
  Scenario: A thread-level online evaluation waits out the thread's idle window
    Given evaluation_processing's senders are connected
    When trace queues an evaluation for a monitor with a thread idle timeout on a threaded trace
    Then executeEvaluation is delayed and deduplicated per thread and evaluator for that idle window

  @unit
  Scenario: A thread-level evaluation's commands share one queue group per thread and evaluator
    Given a monitor with a thread idle timeout and no conversation query
    When two traces of one thread queue an evaluation
    Then both commands sit in one queue group named by the thread and the evaluator
    And a retry, a conversation check, a micro-batch match and a trace-level command keep a group of their own evaluation

  @integration
  Scenario: A thread-level evaluation runs once, the idle window after the thread's last trace
    Given a monitor with a thread idle timeout
    When a thread's first trace queues an evaluation and a second trace queues one before the window ends
    Then the evaluation runs once, on the second trace, the idle window after the second trace
    And not the idle window after the first trace

  @integration
  Scenario: A thread that resumes after it was judged is judged again on its new last trace
    Given a thread judged after its idle window
    When a new trace of the thread queues an evaluation
    Then the evaluation runs again on the new trace, the idle window after it

  @unit
  Scenario: A trace evaluation queued before the pipeline is connected is refused by name
    Given an installed evaluation module whose evaluation_processing senders are not connected
    When trace queues an evaluation
    Then the call is refused naming the missing executeEvaluation sender

  @unit
  Scenario: RAG contexts reach langevals as the chunks' text
    Given a monitor whose contexts mapping carries RAG chunk objects, JSON-encoded or not
    When the evaluator request is built for langevals
    Then each context is the chunk's content, not the JSON envelope around it
    And an unmapped or empty contexts field is sent as no contexts rather than one empty string

  @unit
  Scenario: A conversation mapping that resolves to nothing reaches langevals as no turns
    Given a monitor whose conversation mapping resolves to an empty string
    When the evaluator request is built for langevals
    Then the conversation is sent as an empty list, not as one empty turn
    And an empty turn beside real ones is dropped

  @unit
  Scenario: Invalid evaluator settings are refused even when generation parameters ride along
    Given an evaluator whose settings carry a temperature
    And the evaluator's own settings fail its settings schema
    When the settings are parsed for dispatch on the API route
    Then the parse fails with the schema's error
    And the route answers 400 rather than dispatching the generation parameters alone

  # Replaces "An evaluation's organization count is read once" (Alex, 2026-09-30, option D1a):
  # nurturing names the admin and counts evaluations from its own side, so evaluation needs no
  # ProjectApi. See enterprise/modules/nurturing/specs/nurturing.feature.
  @unit
  Scenario: A settled evaluation is recorded with no organization lookup
    Given an evaluation in a project settles
    When its lifecycle fact is recorded
    Then the fact carries the project, the evaluation, its evaluator type, score and verdict
    And it names no admin and no organization count

  # Keyed by the evaluation, not the project (2026-10-20): keyed by project, every settled
  # evaluation in a project queued behind the one before it, so one busy project held its whole
  # backlog in a single queue group.
  @unit
  Scenario: A settled evaluation's fact is keyed by the evaluation, not its project
    Given two evaluations in the same project settle
    When their lifecycle facts are recorded
    Then each fact is keyed by its own evaluation, so neither waits for the other

  # Queue jobs per result (2026-12-18): digest and nurturing read lw.evaluation.reported
  # themselves, so a settled evaluation no longer sends its own lifecycle fact.
  @unit
  Scenario: A settled evaluation queues no lifecycle job
    Given an evaluation in a project settles
    When its completed or reported event is appended
    Then no job is queued to record its lifecycle fact

  @unit
  Scenario: A lifecycle job the previous release queued is still recorded
    Given the previous release queued a settled evaluation's lifecycle job
    When a worker of this release takes it
    Then the fact is recorded from the evaluation's folded run, as before

  @unit
  Scenario: A queued lifecycle job whose run is not folded yet is delivered again
    Given the previous release queued a settled evaluation's lifecycle job
    And the evaluation's run does not read back yet
    When a worker of this release takes it
    Then nothing is recorded and the job is delivered again

  @unit
  Scenario: A queued lifecycle job whose run was erased with its trace is acknowledged
    Given the previous release queued a settled evaluation's lifecycle job
    And the evaluation's trace was deleted forever, so its run no longer reads back
    When a worker of this release takes it
    Then nothing is recorded and the job is not delivered again

  @unit
  Scenario: A lifecycle fact sent before this release is still recorded
    Given a lifecycle command the previous release queued
    When the lifecycle pipeline takes it
    Then its fact is appended as before

  @unit
  Scenario: A hand-run evaluation's fact is keyed by the run, not its project
    Given two people in the same project each run an evaluation by hand
    When their ran facts are recorded
    Then each fact is keyed by its person and instant, so neither waits for the other
    And the same run sent twice is still one fact

  @integration
  Scenario: An evaluate request that fails validation answers 400 with the sentence
    Given a project API key that may manage evaluations
    When an evaluate door receives a JSON body that omits the data the evaluator scores
    Then it answers 400 with the validation sentence under error
    And the refusal is logged as a warning with the zod issues
    And the evaluator is not run

  @unit
  Scenario: The monitors page's seven-day trend is read through evaluation
    Given a project with one monitor
    When a reader holding evaluations:view and analytics:view asks for the trend
    Then evaluation lists the project's monitors itself and compares the last seven days with the window analytics resolves
    And a project with no monitors answers no rows without querying evaluations

  @unit
  Scenario: An evaluator called before the evaluator service is up is retried, not recorded as a failure
    Given the evaluator service cannot be reached yet, or answers 503 while it starts
    When an evaluation calls an evaluator
    Then the failure is retryable, answers 503 and keeps the code evaluator_execution_error
    And a queued evaluation sends its next attempt, delayed, instead of being recorded as an error

  @unit
  Scenario: An online run whose run key is still waiting for its access is retried, not recorded as an error
    Given a monitor runs a saved code or workflow evaluator
    And the run key minted for the run waits on grants the access projection has not landed yet
    When the evaluation runs
    Then the refusal is not turned into an error result
    And a queued evaluation sends its next attempt, delayed at least as long as the refusal asked
    And once the retry window ends it is recorded as an error, like an evaluator service that stays down

  @unit
  Scenario: A queued online run waits for its run key in one place only
    Given a queued online run of a saved code or workflow evaluator
    When the evaluator mints the run key
    Then the run asks the workflow module not to wait for a pending key itself
    And the queue's retry is the only wait, so neither wait wraps the other

  @unit
  Scenario: A run outside the queue waits for its run key inside the run, then ends as an error
    Given a code or workflow evaluator runs outside the online queue, as the evaluate API does
    And its run key is still pending after the workflow module's own bounded wait
    When the evaluation runs
    Then the result is an error, with no second retry around that wait

  @unit
  Scenario: A run key refused for any other reason still ends as an error result
    Given the run key's mint is refused and a retry would not help
    When a code or workflow evaluator runs
    Then the result is an error, with no retry

  @unit
  Scenario: An evaluator service that timed out is recorded as an error and not called again
    Given the evaluator service answers 504 because it did not finish in time, or our own call to it times out
    When an evaluation calls an evaluator
    Then the evaluator service is called once and not again
    And the failure is not retryable and its message says the evaluator timed out
    And a queued evaluation is recorded as an error with that message, not skipped and not sent again

  @unit
  Scenario: An evaluator service that is briefly unavailable is called again a bounded number of times
    Given the evaluator service answers 503 because its queue is full, or 502
    When an evaluation calls an evaluator
    Then the evaluator service is called again, at most the configured number of retries
    And a 503 that persists fails retryable, so the queue retries it inside the retry window

  @unit
  Scenario: Each failed attempt records an attempt event with its number, error and next try
    Given the evaluator service is not up yet
    When attempt 1 of a queued evaluation fails inside the retry window
    Then an attempt event records attempt 1, the error the customer may see and when the next try is due
    And attempt 2 is sent with the same evaluation, delayed until that time, and measured from the first try
    And the next attempt is not collapsed onto the first send or onto another attempt

  @unit
  Scenario: Attempts back off from five seconds, doubling, up to ten minutes
    Given an attempt failed because the evaluator service was not up
    When the next attempt is planned
    Then it waits five seconds after attempt 1, doubling with each attempt
    And never less than the evaluator service asked for, nor more than ten minutes

  @unit
  Scenario: An evaluator service that stays down is recorded as an error once the retry window ends
    Given the evaluator service has been unreachable since the evaluation was first tried
    And the retry window is two hours by default, a deployment setting
    When the evaluation fails retryably and its next attempt would start after the retry window
    Then it is recorded as an error, as before
    And no further attempt is sent

  @unit
  Scenario: The retry window is counted from the first attempt, not from when the trace ran
    Given an evaluation of a trace that ran two days ago
    When its first attempt fails because the evaluator service was not up
    Then attempt 2 is sent and carries when attempt 1 ran
    And no further attempt is sent once the retry window has passed since attempt 1

  @unit
  Scenario: A retry queued by the previous release keeps its old retry window
    Given attempt 2 of an evaluation was queued before attempts named when the first one ran
    When it fails after the retry window has passed since its trace event
    Then it is recorded as an error, as the previous release would have

  @unit
  Scenario: A retried evaluation always ends with a result
    Given attempt 1 failed because the evaluator service was not up
    When attempt 2 runs again and its monitor is gone or its preconditions are no longer met
    Then the evaluation is recorded as skipped, not left retrying
    And attempt 2 is not dropped by the sampling roll that attempt 1 already passed

  @unit
  Scenario: A retrying evaluation shows as in progress
    Given the evaluator service is not up yet
    When an attempt of the evaluation fails inside the retry window
    Then the run is in progress and shows its number of attempts, the last attempt's time and error, and the next try

  @unit
  Scenario: A run that ends after failed attempts keeps how many attempts failed
    Given a run with failed attempts
    When the run is recorded as processed, skipped or an error
    Then it keeps its number of attempts and its last attempt's time and error
    And it has no next try
