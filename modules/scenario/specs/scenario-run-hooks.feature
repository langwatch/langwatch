Feature: Scenario run hooks: setup and teardown
  As a person who tests a connected agent or a Scenario Connector agent with scenarios
  I want the platform to run the agent's setup before the turns and its teardown after
  So that a scenario starts from known test data and leaves none behind.

  Background: how a run uses hooks.
    The order is setup, turns, teardown. Hooks run for scenario runs only.
    Parameters come from the run parameters, one value per name per run.
    The child sends each hook's result on its result line; the parent records
    it as a platform event folded into the run. Decided in ADR-180. A Scenario
    Connector agent's setup, call and teardown are code blocks LangWatch stores and
    runs in the code runner, decided in ADR-194.

  Rule: Order and state

    @integration
    Scenario: A run calls setup, then the turns, then teardown
      Given a connected agent that declares both hooks
      When a scenario runs against it
      Then the calls arrive in the order setup, turn, turn, teardown

    @integration
    Scenario: The state from setup reaches every turn and the teardown
      Given a setup that returns the state "order 42"
      When a scenario runs with two turns
      Then each turn call carries "order 42"
      And the teardown call carries "order 42"

    @integration
    Scenario: A turn's state update replaces the state for later calls
      Given a turn that returns the state update "order 43"
      When the next turn and the teardown are called
      Then both carry "order 43"

    @unit
    Scenario: The simulated user and the judge see the current state each turn
      Given a run whose setup returned no changes and whose state is "order 42"
      When the simulated user and the judge are given a turn
      Then both read "order 42"
      And after a state update both read the update on the next turn

    @unit
    Scenario: Hook parameters use the same value as the agent for the same run
      Given the run parameter loyalty_tier is "gold"
      When setup, a turn and teardown are called
      Then each receives loyalty_tier "gold"

  Rule: Teardown always runs

    @integration
    Scenario: Teardown runs after a passing run
      Given a run that passes
      Then teardown was called once

    @integration
    Scenario: Teardown runs after a failing run
      Given a run whose judge fails
      Then teardown was called once

    @integration
    Scenario: Teardown runs after setup fails
      Given a setup that raises an error
      Then no turn is called
      And teardown was called once

    @integration @unimplemented
    Scenario: Teardown after a failed setup receives the partial state
      Given a setup that fails after reporting partial state
      Then the teardown call carries that partial state

    @integration
    Scenario: Teardown runs after setup times out
      Given a setup that does not answer within its timeout
      Then teardown was called once

    @integration @unimplemented
    Scenario: Teardown runs when the run is cancelled
      Given a run cancelled during the turns
      Then teardown was called once

    @unit
    Scenario: The child runs teardown in a finally
      Given a child whose turns throw
      When the child exits its run
      Then teardown was attempted before the result line was written

    # Decided in principle. The mechanism is open.
    @integration @unimplemented
    Scenario: A killed child gets a fallback teardown from the parent worker
      Given a child process killed after setup
      When the parent worker sees the child die
      Then the parent worker runs a teardown with the last known state
      And the run records the hook as run by the fallback

    @integration @unimplemented
    Scenario: A killed child that never finished setup gets no fallback teardown call without state
      Given a child killed before setup answered
      When the parent worker sees the child die
      Then the parent worker runs a teardown with no state

  Rule: Setup failure and scoring

    @integration
    Scenario: A run whose setup failed is not scored
      Given a setup that fails
      Then the run has no verdict
      And the run shows the setup error

    @integration
    Scenario: A run whose setup timed out is not scored
      Given a setup that exceeds its timeout
      Then the run has no verdict
      And the run shows a timeout error

    @unit
    Scenario: Setup failures are excluded from the batch pass rate
      Given a batch of 4 runs: 2 passed, 1 failed and 1 whose setup failed
      When the batch summary is computed
      Then the pass rate is 2 of 3
      And the summary counts 1 run as not scored

    @unit
    Scenario: Setup failures are excluded from the suite roll-up
      Given a suite whose latest batch has a run whose setup failed
      When the suite roll-up is computed
      Then that run is not in the pass-rate denominator

    @unit
    Scenario: Server-side pass rates leave out a run whose setup failed
      Given a batch of 3 runs: 1 passed, 1 failed and 1 that finished ERROR because its setup failed
      When the batch counts, the set roll-up and the results stat strip are read
      Then the run whose setup failed is neither a failure nor in the pass-rate denominator
      And the results list reads it as "Not scored"

    @unit
    Scenario: A run whose setup failed is measured from its queued time
      Given a run that finished without starting, because its setup failed
      When its hook results are recorded
      Then its duration runs from the time it was queued
      But a run without a hooks record that never started keeps no duration

    @unit
    Scenario: A batch where every setup failed has no pass rate
      Given a batch whose runs all failed in setup
      When the batch summary is computed
      Then the pass rate is shown as not available, not as zero

  Rule: Teardown never changes the score

    @unit
    Scenario: A failed teardown leaves a passing verdict passing
      Given a run that passed and a teardown that raises
      Then the run verdict is still success
      And the run shows the teardown error

    @unit
    Scenario: A failed teardown leaves a failing verdict failing
      Given a run that failed and a teardown that raises
      Then the run verdict is still failure

    @unit
    Scenario: A failed teardown shows the state it was given and a warning
      Given a teardown that raises with the state "order 42"
      Then the run shows the state "order 42"
      And the run shows "Test data may be left behind."

    # The record keeps the status timed_out; the run reads "Teardown failed" with the timeout error.
    @unit
    Scenario: A teardown that times out counts as failed
      Given a teardown that does not answer within its timeout
      Then the run shows "Teardown failed" with the timeout error
      And the verdict is unchanged

    @unit
    Scenario: A teardown's returned object is shown on the run
      Given a teardown that returns { "deleted": 3 }
      Then the run shows { "deleted": 3 } as the teardown result

    @integration
    Scenario: A run opened from Agent testing shows its hooks
      Given a run opened from Agent testing whose setup failed and whose teardown returned an object
      Then the wide run drawer shows "Not scored", the Setup band with its error and the Teardown band with the object
      And it does not show "No response"

    @unit
    Scenario: The simulation runs API returns the setup and teardown hook results
      Given a run whose setup returned state and whose teardown returned an object and failed
      When the run is read from GET /simulation-runs/{id}
      Then the response carries hooks.setup with its status, duration, trace id and state
      And hooks.teardown with its status, returned object and error

    @unit
    Scenario: A simulation run of an agent without hooks has no hooks field
      Given a run whose agent declared no hooks
      When the run is read from the simulation runs API
      Then the response has no hooks field

  # Hook state is whatever the agent returns, so the run reads it generically: JSON for all of it,
  # a "Created" list for the entities in it, and one summary line for a teardown that succeeded.
  Rule: How a run shows the state its hooks returned

    @integration
    Scenario: Setup's state shows as JSON you can fold and copy
      Given a setup that returns the state { "project": { "id": "project_1", "name": "Langy test" }, "traces": ["trace_1", "trace_2"] }
      When the run is opened
      Then "Handoff state" shows that state as indented JSON
      And every non-empty object and array in it has a fold toggle
      And folding "project" hides its fields
      And copying puts the state on the clipboard as JSON indented by two spaces

    @integration
    Scenario: A long string in the state shows in full
      Given a setup that returns a state holding a 250-character string
      When the run is opened
      Then "Handoff state" shows all 250 characters of it

    @integration
    Scenario: Teardown's returned object shows as JSON you can fold and copy
      Given a teardown that returns { "archivedProjects": ["project_1"], "errors": [] }
      When the run is opened
      Then "Returned by teardown" shows that object as indented JSON
      And copying puts the object on the clipboard as JSON indented by two spaces

    @unit
    Scenario: Setup's entities are the top-level objects with an id, or lists of them
      Given a setup state with a project that has an id and a name, a list of two traces that have ids and no names, a list of plain strings and a count
      When its created entities are read
      Then there is one entity for the project, named by its name, and one for each trace, named by its id
      And each entity's type is the key it came under
      And the plain strings and the count are not entities

    @unit
    Scenario: A created entity links only to an http or https url
      Given entities whose url is https, http, "javascript:" and missing
      When their created entities are read
      Then only the https and http entities carry a link

    @integration
    Scenario: Setup lists what it created, linking in a new tab
      Given a setup whose state holds a project with an https url and a list of two traces without one
      When the run is opened
      Then "Created" lists the project and the two traces, one row each
      And only the project's row is a link, and it opens in a new tab

    @integration
    Scenario: Setup that created no entities shows no "Created" list
      Given a setup that returns the state { "order_id": "42" }
      When the run is opened
      Then the Setup band shows no "Created" list

    @unit
    Scenario: A teardown's returned object sums up in one line
      Given a teardown that returns { "archivedProjects": ["p1"], "keptTraces": [5 ids], "errors": [], "note": "done" }
      When its summary is read
      Then the summary reads "archivedProjects 1 · keptTraces 5 · errors 0 · note"

    @integration
    Scenario: Only a teardown that succeeded shows the summary line
      Given a teardown that returned { "keptTraces": ["trace_1", "trace_2"] } and succeeded
      When the run is opened
      Then the Teardown band shows "keptTraces 2" above "Returned by teardown"
      And a teardown that failed shows no summary line

    @integration
    Scenario: A state over 64 KiB shows the note and no JSON
      Given a setup whose state was over 64 KiB
      When the run is opened
      Then the Setup band shows "The state was over 64 KiB, so the run keeps no copy of it."
      And it shows no state JSON and no "Created" list

    @integration
    Scenario: Hook changes over a limit show the note
      Given a setup with a state whose changes were over a limit
      When the run is opened
      Then the Setup band shows "Setup's changes were over a limit, so the run keeps no copy of them."
      And it does not show "Setup reported no changes." or the hint to return changes
      And it shows no "Created" list, and the state is folded under "Handoff state"
      And a teardown whose changes were over a limit shows "Teardown's changes were over a limit, so the run keeps no copy of them."

  Rule: Timeouts

    @unit
    Scenario: Each hook defaults to 60 seconds
      Given a scenario with no hook timeout
      Then the setup and teardown timeouts are 60 seconds

    @unit @unimplemented
    Scenario: A scenario sets its own hook timeout
      Given a scenario that sets a 120 second hook timeout
      Then the setup and teardown timeouts are 120 seconds

    @unit @unimplemented
    Scenario: A hook timeout is never longer than the child's lifetime
      Given a scenario that sets a hook timeout above the child's lifetime
      Then the scenario is refused with a message naming the limit

  Rule: Where hooks run

    @unit @unimplemented
    Scenario Outline: Surfaces other than a scenario run never call hooks
      Given a connected agent that declares both hooks
      When it is called from <surface>
      Then no setup or teardown call is made

      Examples:
        | surface              |
        | an experiment        |
        | the Test button      |
        | langwatch agent run  |

    @unit
    Scenario: An agent with no hooks runs as today and is marked "No hooks"
      Given a connected agent that declares no hooks
      When a scenario runs against it
      Then only turn calls are made
      And the run shows "No hooks"

    @unit
    Scenario: HTTP and code agents never call hooks
      Given an HTTP agent
      When a scenario runs against it
      Then the run shows "No hooks"

    @unit
    Scenario: An agent that declared only teardown gets only teardown
      Given an agent that declares teardown and not setup
      When a scenario runs against it
      Then no setup call is made
      And teardown is called with no state

    # Decided 2026-10-19 by Drew's assistant under delegation (reversible); see ADR 180.
    @integration
    Scenario: A run of an agent with hooks goes to the Node child when the Go runner is on
      Given a project with the release_scenario_go_runner_enabled flag on
      And an agent that declares hooks
      When a scenario runs against it
      Then the run is routed to the Node child

    # Decided 2026-10-19 by Drew's assistant under delegation (reversible); see ADR 180.
    @integration
    Scenario: A run of an agent without hooks still goes to the Go runner when the flag is on
      Given a project with the release_scenario_go_runner_enabled flag on
      And an agent that declares no hooks
      When a scenario runs against it
      Then the run is routed to the Go runner

  Rule: Rerun and keep data

    @integration
    Scenario: Rerun and keep data skips teardown for that rerun
      When a person reruns a run with "Rerun and keep data"
      Then setup and the turns run
      And teardown is not called
      And the run shows "Teardown skipped"

    @unit @integration
    Scenario: A run with no known target type offers no "Rerun and keep data" and is not marked "No hooks"
      Given a finished run whose target type is unknown and that recorded no hooks
      Then the run does not show "No hooks"
      And the run offers no "Rerun and keep data"

    @integration
    Scenario: A connector run offers "Rerun and keep data"
      Given a finished run on a connector agent whose teardown ran
      When the person picks "Rerun and keep data"
      Then the run is queued again against that connector agent with keep data

    @unit @unimplemented
    Scenario: Keep data is never saved to a plan
      Given a run started with "Rerun and keep data"
      When the person saves the run into a plan
      Then the saved plan does not carry keep data

    @unit
    Scenario: A teardown that did not happen by accident reads "Teardown not run"
      Given a run whose agent went offline before teardown, after a setup that succeeded
      Then the run shows "Teardown not run"
      And it does not show "Teardown skipped"
      And the run shows "Test data may be left behind."

  Rule: Recording

    @unit
    Scenario: Each hook result is recorded on the run
      Given a child result line with a setup result and a teardown result
      When the job completes
      Then the run records, for each hook, its status, duration, trace, state or returned object and error

    @unit
    Scenario: A result line with no hook results records nothing
      Given a child result line with no hook results
      When the job completes
      Then nothing is recorded on the run

    @unit
    Scenario: Recording hooks after the run finished keeps the run finished
      Given a run that finished with the verdict "success"
      When the hook results are recorded
      Then the run keeps its status, its verdict and its finish time

    # Decided 2026-10-19 by Drew's assistant under delegation (reversible); see ADR 180.
    @unit
    Scenario: A hook's error is cut to the length the record keeps
      Given a hook result whose error is longer than 1000 characters
      When the result is recorded
      Then the record keeps the first 1000 characters of the error

    @integration
    Scenario: A failed setup's record keeps the state it returned
      Given a setup that failed with the state {"accountId": "acct_42"} beside its error
      When the run is recorded
      Then setup's record is "failed" with the state {"accountId": "acct_42"}

    @unit
    Scenario: A failed setup whose record cannot be written is logged as an error
      Given a run whose setup failed
      When its hook results cannot be recorded
      Then the worker logs an error naming the run
      And the job does not fail

    @unit
    Scenario: Hook state over the cap is cut and marked
      Given a hook result whose state is over 64 KiB
      When the result is recorded
      Then the record marks the state as too large and keeps no partial copy

    @unit
    Scenario: Call block changes over the cap are dropped and marked
      Given a run whose call blocks reported changes over 64 KiB in all
      When the result is recorded
      Then the record keeps the turns that fit, drops the rest whole and marks the calls as too large
      And the conversation says the later turns' changes were not kept

    @unit
    Scenario: Hook changes over a limit are dropped and marked
      Given a hook result, from the child or posted to /api/scenario-events, whose changes break a limit
      When the result is recorded
      Then the record keeps none of the changes and marks them as too large
      And changes at a limit and within every other one are kept as they came
      And a call block turn whose changes break a limit keeps none of them and is marked on its own
      And the conversation says that turn's changes were over a limit

    @integration
    Scenario: The processor records hooks off the child's result line
      Given a scenario child that writes a result line naming a setup and a teardown result
      When the processor runs the job and the child exits
      Then the run records both hooks

  # Decided in ADR-237: a hook reports what it changed as plain sentences; state stays handoff data.
  Rule: What changed

    @unit
    Scenario: The simulated user and the judge read the parameters and what setup changed, not the state
      Given the run parameters loyaltyTier "gold" and refundAmount 49.95
      And a setup that returned the changes "Created account acct_42 with loyalty tier gold" and "Added order ord_7" and the state accountId "acct_42"
      When the simulated user and the judge are given a turn
      Then both read the system note "Parameters: loyaltyTier=gold, refundAmount=49.95" and "Setup changed: Created account acct_42 with loyalty tier gold; Added order ord_7"
      And neither reads the state

    @unit
    Scenario: A red team run's judge reads what setup changed
      Given a red team run whose setup returned the change "Created account acct_42"
      When the judge is given a turn
      Then it reads the system note "Setup changed: Created account acct_42"
      And the attacker is left as it is

    @unit
    Scenario: A setup that returns no changes still shows its state to the judge
      Given a setup that returned the state accountId "acct_42" and no changes
      When the simulated user and the judge are given a turn
      Then both read "Current test state" with the state
      And the setup result has a state and no changes, which the run page reads as the hint to return changes

    @unit
    Scenario: A run with no parameters and an empty list of changes adds no note, whatever its state
      Given a run with no parameters whose setup returned an empty list of changes and a state
      When the simulated user and the judge are given a turn
      Then neither is given a system note

    @unit
    Scenario: The note prints object and list parameters as JSON and strings as they are
      Given the run parameters customer {"tier": "gold", "orders": 2}, orders [{"id": "ord_7"}, "ord_8"] and loyaltyTier "gold"
      When the simulated user and the judge are given a turn
      Then the note reads customer={"tier":"gold","orders":2} and orders=[{"id":"ord_7"},"ord_8"]
      And it reads loyaltyTier=gold, without quotes
      And it never reads "[object Object]"

    @unit
    Scenario: A connector setup may return changes beside its state and secrets
      Given a connector setup block that returns the changes "Created account acc_1", a state and a run-scoped secret
      When setup runs
      Then setup records "ok" with the changes "Created account acc_1" and the state

    @unit
    Scenario: A connector setup that fails another check keeps the changes it reported on its record
      Given a connector setup block that returns the changes "Created account acc_1" and 51 secrets
      When setup runs
      Then setup records "failed" with the changes "Created account acc_1"
      And a failed setup whose changes break a limit records none of them, marked as over a limit

    @unit
    Scenario: A connector setup whose changes are not a list of strings fails, naming the shape
      Given a connector setup block whose changes are not a list of strings
      When setup runs
      Then it fails with a message naming the shape

    @unit
    Scenario: A connector block whose changes break a limit keeps its answer, with the changes dropped and marked
      Given any connector block whose changes are over 50 lines, have a line over 500 characters or are over 16 KiB in all
      When that block runs
      Then the block succeeds: setup keeps its state, the call answers its reply and teardown records "ok"
      And the run keeps none of that block's changes and marks them as too large
      And the judge and the simulated user are shown neither setup's changes nor its state

    @unit
    Scenario: A connector block's changes are scrubbed of secrets
      Given a connector setup block whose change names a secret the connector holds
      When setup runs
      Then the recorded change holds "[redacted]" in its place

    @unit
    Scenario: A connector teardown's changes are recorded beside what else it returned
      Given a connector teardown block that returns the changes "Deleted account acc_1" and deleted 1
      When teardown runs
      Then teardown records the changes "Deleted account acc_1" and the returned object deleted 1

    @unit
    Scenario: A connector teardown that returns only a state shows what it holds
      Given a connector whose teardown block returns {"state": {"deleted": 1}}
      When the run's teardown is recorded
      Then the returned object is {"deleted": 1}

    @unit
    Scenario: A connector teardown whose state is not an object shows the whole answer
      Given a connector whose teardown block returns {"state": "pending"}
      When the run's teardown is recorded
      Then the returned object is {"state": "pending"}

    @unit
    Scenario: A connector block's changes field that is not a list of strings is not read
      Given a connector block written before changes, whose `changes` field is not a list of strings
      When its teardown or call block answers
      Then teardown's whole answer is the returned object, and the call block's reply is used
      And neither records changes

    @integration
    Scenario: Each change a hook reports is a scenario.change span event on its hook span
      Given a setup that returns the changes "Created account acc_1" and "Added order ord_7"
      And a teardown that returns the changes "Deleted account acc_1"
      When a scenario runs
      Then the "scenario.setup" span has a "scenario.change" event per setup change, its summary the change
      And the "scenario.teardown" span has a "scenario.change" event with the summary "Deleted account acc_1"
      And the setup span is exported and its trace id kept on the setup result, though setup runs before the scenario starts

    @integration
    Scenario: A connector call block's changes attach to their turn
      Given a connector call block whose second turn returns the changes "Refunded order ord_7"
      When a scenario runs with two turns
      Then the second turn's span has a "scenario.change" event with the summary "Refunded order ord_7"
      And the run's hooks record the changes "Refunded order ord_7" under turn 1
      And the simulated user and the judge are not shown them, neither in a note nor in the trace the judge reads

    @unit
    Scenario: The judge's change-blind span collector forwards every collector method
      Given the scenario library's judge span collector
      When the change-blind collector that wraps it is checked
      Then it forwards every method the library's collector has to the collector the tracer feeds

    @integration
    Scenario: A connected agent's setup changes reach the judge's note
      Given a connected agent whose setup answers the changes "Created account acct_42" and the state accountId "acct_42"
      When a scenario runs against it
      Then the setup result records the changes
      And the simulated user and the judge read "Setup changed: Created account acct_42" and not the state

    @unit
    Scenario: Changes are kept on the run with the hook results
      Given a child result line whose setup reported changes and whose call blocks reported changes on a turn
      When the result is recorded
      Then the run keeps the setup's changes and each turn's changes
      And a result line with only call block changes is still recorded

    @unit
    Scenario: The run shows what setup changed, with the handoff state collapsed
      Given a setup that returned the changes "Created account acct_42" and "Added order ord_7" and the state accountId "acct_42"
      When the run is opened
      Then the Setup band lists "Created account acct_42" and "Added order ord_7"
      And the state accountId "acct_42" is collapsed under "Handoff state" until it is opened
      And the band shows no "Created" list, so each change is named once

    @unit
    Scenario: A setup that returns no changes shows its state and a hint to return changes
      Given a setup that returned the state accountId "acct_42" and no changes
      When the run is opened
      Then the Setup band shows, first under its title, a note that the judge and the simulated user read the state until setup returns changes
      And it shows the state accountId "acct_42" under "Handoff state"

    @unit
    Scenario: A setup that returns an empty list of changes says so
      Given a setup that returned an empty list of changes and no state
      When the run is opened
      Then the Setup band shows "Setup reported no changes."

    @unit
    Scenario: A call block's changes show under their turn
      Given a run whose call block reported "Looked up order ord_3" on its first turn and "Refunded order ord_3" on its second
      And both turns share one trace
      When the run is opened
      Then each change shows under the agent's reply on its own turn
      And a change on a turn with no reply to show it under shows after the conversation

    @unit
    Scenario: A red team run shows its call block's changes after the conversation
      Given a red team run whose call block reported changes on its first three turns
      And the attacker rolled the second turn back after a refusal, removing its reply
      When the run is opened
      Then no change shows under a reply, since the replies no longer line up with the calls
      And each turn's changes show after the conversation, under the turn they were reported on

    @unit
    Scenario: A red team run that errors still shows its call block's changes after the conversation
      Given a red team run whose call block reported changes before the run threw
      When the child reports the failed run
      Then the run's hooks record is marked as one whose turns may roll back, and the mark is kept on the run
      And when the run is opened, each turn's changes show after the conversation, with no red team report needed

    @unit
    Scenario: A teardown's changes are shown on the run
      Given a teardown that returned the changes "Deleted account acct_42"
      When the run is opened
      Then the Teardown band lists "Deleted account acct_42" first, above anything else teardown returned

  # Decided in ADR-194: a Scenario Connector agent's blocks are code LangWatch stores and runs.
  Rule: Scenario Connector agents

    @integration
    Scenario: A connector agent runs setup, a call per turn, then teardown in the code runner
      Given a connector agent with a setup, a call and a teardown block
      When a scenario runs against it with two turns
      Then the code runner gets setup, call, call, teardown in that order
      And each block is posted as the one code node of a workflow
      And the scenario child never evaluates a block itself

    @integration
    Scenario: The call block gets the message, the history, the state and the run-scoped secrets
      Given a setup block that returns the state accountId "acc_1" and the run-scoped secret ACCOUNT_TOKEN
      When a turn is played
      Then the call block receives the user's message, the history and the state accountId "acc_1"
      And it can read ACCOUNT_TOKEN as a secret
      And its reply is the agent's answer

    @unit
    Scenario: Every connector block gets the run, the parameters and its idempotency key
      Given a run with the parameter persona "gold"
      When the setup, call and teardown blocks are called
      Then each receives the run ids, the parameters and the key "<scenarioRunId>:<attemptId>:<kind>", the call block with ":<turn>" added
      And teardown receives the state setup returned

    @unit
    Scenario: Each call turn of a connector run gets its own idempotency key
      Given a connector run that plays two turns
      When the call block is called for each turn
      Then the first call's key ends in ":call:0" and the second's in ":call:1"

    @unit
    Scenario: Every connector block gets the scenario's conversation id
      Given a connector run whose scenario plays its turns under the conversation id "thread_1"
      When the setup, call and teardown blocks are called
      Then each receives the threadId "thread_1"

    @integration
    Scenario: Every connector block gets the child's conversation id, not the turn's
      Given a connector agent built for a run under the conversation id "thread_child"
      When the scenario plays its turns on the conversation "thread_lib"
      Then setup, the call block and teardown each receive the threadId "thread_child"

    @unit
    Scenario: Only a connector run gets its conversation id from the child
      Given a scenario run against a connector agent, and one against any other target
      When the child picks each run's conversation id
      Then the connector run gets a conversation id of its own
      And the other run gets none, so the scenario library mints it as before

    @integration
    Scenario: A connector call block's state replaces the run state for later calls, teardown and the judge
      Given a setup block that returns the state accountId "acc_1"
      And a call block whose first turn returns a reply and the state accountId "acc_2"
      When a scenario runs with two turns
      Then the second call and the teardown receive the state accountId "acc_2"
      And the run state the simulated user and the judge read is accountId "acc_2"

    @integration
    Scenario: A call-only connector's state reaches the simulated user and the judge
      Given a connector agent with a call block and no setup or teardown
      And its call block returns a reply and the state accountId "acc_2"
      When the turn is played
      Then the simulated user and the judge each read the state accountId "acc_2"

    @unit
    Scenario: A connector call block that returns only a reply keeps the run state
      Given a setup block that returns the state accountId "acc_1"
      And a call block that returns only a reply
      When two turns are played
      Then the second call and the teardown receive the state accountId "acc_1"

    @unit
    Scenario: A connector call block's state that is not an object or over 64 KiB fails the turn
      Given a setup block that returns the state accountId "acc_1"
      And a call block that returns a reply with a state that is not an object, or over 64 KiB
      When the turn is played
      Then the turn fails naming the state's shape or the cap
      And the run state stays accountId "acc_1"

    @unit
    Scenario: A connector call block's state is scrubbed of secrets before it is kept
      Given a call block that returns a state holding a secret the connector names
      When the turn is played
      Then the run state holds "[redacted]" in its place

    @unit
    Scenario: A number in a connector call block's state that equals a secret is scrubbed
      Given a connector that names the secret value "123456789"
      And a call block that returns the state token 123456789
      When the turn is played
      Then the run state holds "[redacted]" for token

    @unit
    Scenario: Agent testing never runs a connector agent's call block
      Given a connector agent
      When it is picked for a one-turn agent test
      Then the test is refused as not testable
      And no call block runs

    @unit
    Scenario: A connector agent's blocks receive only the secrets it names
      Given a project with the secrets SHOP_ADMIN_KEY and OTHER_KEY
      And a connector agent that names SHOP_ADMIN_KEY
      When the run is prepared
      Then the run carries SHOP_ADMIN_KEY and not OTHER_KEY

    @unit
    Scenario: The state never chooses where a connector block runs
      Given a setup block that returns a state holding a URL
      When the call and teardown blocks run
      Then they are posted to the same code runner as setup
      And the URL reaches them only as data in their input

    @integration
    Scenario: Run-scoped secrets stay out of the record, the reply and every error
      Given a setup block that returns a run-scoped secret and puts the same value in its state
      When the run records setup and a call echoes the value
      Then the recorded state holds "[redacted]" in its place
      And the reply holds "[redacted]" in its place

    @unit
    Scenario: A secret is redacted in its encoded forms too
      Given a run-scoped secret value
      When a block returns it in base64, URL-safe base64, URL-encoded form or inside an object key
      Then every such form reads "[redacted]" in setup's state and in teardown's returned object

    @integration
    Scenario: A connector setup that raises leaves the run not scored and still runs teardown
      Given a setup block that raises an error
      When a scenario runs against the agent
      Then no call block runs
      And setup records "failed" with the traceback as its error
      And the teardown block was called once

    @integration
    Scenario: A connector setup that does not answer in time records a timeout
      Given a setup block that runs past its budget
      When a scenario runs against the agent
      Then setup records "timed_out"
      And the teardown block was called once

    @integration
    Scenario: A connector block whose code runner fails records failed without internal addresses
      Given a setup block and a code runner that answers non-2xx, cannot be reached or answers no JSON
      When a scenario runs against the agent
      Then setup records "failed" with the cause
      And the error holds no internal address

    @unit
    Scenario: A connector setup state over 64 KiB fails setup
      Given a setup block that returns a state over 64 KiB
      Then setup records "failed" naming the cap

    @unit
    Scenario: A connector setup that answers outside the state shape fails setup
      Given a setup block that returns {"accountId": "acc_1"} instead of a state
      Then setup records "failed" naming the expected { changes?, state?, secrets? } shape

    @unit
    Scenario: A connector setup that fails on its state still lets teardown remove its data
      Given a setup block that makes test data, returns the run-scoped secret ACCOUNT_TOKEN and a state over 64 KiB or not an object
      When a scenario runs against the agent
      Then setup records "failed" with no secret value, and a state over 64 KiB marked too large and kept in no copy
      And the teardown block can read ACCOUNT_TOKEN
      And it receives the state setup returned, scrubbed, when that state is an object

    @unit
    Scenario: A connector setup secret whose name is not a secret name fails setup
      Given a setup block that returns the run-scoped secret "account-token"
      Then setup records "failed" naming "account-token"
      And the error holds no secret value

    @unit
    Scenario: A connector setup secret cannot replace a project secret of the same name
      Given a connector agent that names the project secret SHOP_ADMIN_KEY
      And a setup block that returns its own SHOP_ADMIN_KEY
      Then setup records "failed" with "Setup returned secret SHOP_ADMIN_KEY, which is already a project secret."
      And the teardown block reads the project's SHOP_ADMIN_KEY

    @unit
    Scenario: A connector agent that names a missing secret fails setup before any block runs
      Given a connector agent that names a secret the project does not have
      When the run is prepared and started
      Then setup records "failed" naming the secret
      And the code runner is not called

    @unit
    Scenario: A connector config names at most 50 secrets
      Given a connector config that names 51 secrets
      Then the config is refused
      And a config that names 50 secrets is accepted

    @unit
    Scenario: A connector agent that names more than 50 secrets fails setup before any secret is read
      Given a connector agent saved before the cap that names 51 secrets
      When the run is prepared
      Then the run carries a refusal naming the limit of 50
      And no secret is read

    @unit
    Scenario: A refused connector records its teardown as not run
      Given a connector agent with a teardown block that is refused before it runs
      When a scenario runs against it
      Then setup records "failed" with the refusal
      And teardown records "not_run", marked refused
      And the code runner is not called

    @integration
    Scenario: A refused connector run shows only the refusal as a failure
      Given a connector run refused before any block ran, so setup failed and teardown did not run
      And teardown is recorded as refused
      Then the run shows "Setup failed" with the refusal
      And teardown's reason reads as a note, not as an error
      And the run does not show "Test data may be left behind."

    @integration
    Scenario: A failed setup followed by a teardown that did not run still warns
      Given a run whose setup failed after it made test data
      And whose teardown did not run because the agent went offline
      Then the run shows "Teardown not run"
      And the run shows "Test data may be left behind."

    @integration
    Scenario: A connector agent is offered as a scenario run target
      Given a connector agent
      When the person opens the target picker of a scenario
      Then the connector agent is listed with its connector mark
      And choosing it makes it the scenario's run target

    # A suite target may be a connector, so Save & Run and every Agent testing Run reach one.
    @integration
    Scenario: A run plan can target a connector agent
      Given a connector agent
      When the Agent testing run dialog lists the agents to run against
      Then the connector agent is offered enabled
      And running against it queues a run plan whose target is type "connector"

    @integration
    Scenario: Running again from a connector run offers the connector
      Given a finished run on a connector agent and no target remembered for the scenario
      When the person presses "Run again" on the run
      Then the run modal opens on that connector agent
      And running it goes against the connector agent

    @integration
    Scenario: Running again from a run on any other agent type opens the modal with no target chosen
      Given a finished run on a connected agent and no target remembered for the scenario
      When the person presses "Run again" on the run
      Then the run modal opens with no target chosen

    @integration
    Scenario: A secret in a connector block's error is scrubbed
      Given a teardown block whose traceback prints a secret it was given
      Then the teardown error holds "[redacted]" in its place

    @unit
    Scenario: A secret across a connector error's length limit leaves none of itself in the record
      Given a block traceback or a code runner answer longer than the error a run keeps
      And a secret the block was given that starts before that length and ends after it
      When the error is recorded
      Then it holds neither the secret nor its first 8 characters

    @unit
    Scenario: A secret holding an address is scrubbed before addresses are redacted
      Given a secret the block was given that holds an internal address
      And a block error that echoes that secret
      When the error is recorded
      Then it holds no part of the secret

    @unit
    Scenario: A multi-line secret JSON-escaped in a reply or a code-runner answer leaves none of itself
      Given a multi-line secret the block was given, such as a PEM key
      When the call block returns it nested in an object reply, or the code runner answers a block with an HTTP error whose JSON body holds it
      Then the reply and the recorded error hold no part of the secret

    @unit
    Scenario: A connector setup that returns more than 50 secrets, or over 64 KiB of them, fails setup
      Given a setup block that returns 51 run-scoped secrets, or secrets over 64 KiB together
      When setup's answer is checked
      Then setup records "failed" naming the limit and no value
      And none of those secrets reaches the call or teardown
      And setup's state still reaches teardown, so its data can be removed

    @integration
    Scenario: A failed connector teardown leaves the verdict unchanged
      Given a passing run whose teardown block raises
      Then the run verdict is still success
      And teardown records "failed"

    @integration
    Scenario: Rerun and keep data skips a connector teardown
      Given a run started with "Rerun and keep data" against a connector agent
      Then the teardown block is not called
      And teardown records "skipped"

    @integration
    Scenario: A call block that raises fails the turn with its scrubbed error
      Given a call block whose traceback prints a secret it was given
      When a turn is played
      Then the turn fails with the traceback
      And the error holds "[redacted]" in place of the secret

    @unit
    Scenario: A run of a connector agent goes to the Node child
      Given a project with the release_scenario_go_runner_enabled flag on
      And a connector agent with only a call block
      When a scenario runs against it
      Then the run is routed to the Node child

    # The owner released connectors to everyone (Drew, #scenario, 4 Dec 2026): the flag is on by
    # default everywhere and stays only as an operator's kill switch.
    @unit
    Scenario: The connector release flag is on by default on every deployment
      Given the product flag release_scenario_connector_steps
      Then its default is on, on cloud and on a self-hosted install

    @unit
    Scenario: With the release flag switched off a connector agent runs no block and is not scored
      Given an operator switched release_scenario_connector_steps off for the project
      And a connector agent with only a call block
      When a scenario runs against it
      Then setup records "failed" with "Connector steps are not released for this project yet."
      And no secret row is read
      And the code runner is not called

    @unit
    Scenario: With the release flag on a connector agent's blocks run
      Given a project with release_scenario_connector_steps on
      When the run is prepared
      Then the run carries no refusal

    @unit
    Scenario: An organisation rule for the release flag releases a connector run
      Given release_scenario_connector_steps is on for the project's organisation by a targeting rule
      When the run is prepared
      Then the flag is asked with the project's organisation
      And the run carries no refusal, as the card shows for that organisation

    # The Python code runner has no app-level egress fence yet (ADR-194, Isolation and egress).
    @integration @unimplemented
    Scenario: A connector block's outbound calls pass the deployment's egress policy
      Given a deployment that refuses private and metadata addresses
      When a connector block calls a metadata address
      Then the call is refused

  # Decided 10 Dec 2026 (decision record drop-scenario-fixtures): a parameter value is a scalar or
  # any JSON object or list. LangWatch checks only its size and depth and passes it through
  # unchanged; there are no entity types, no {"$ref"} links and no schema defaults.
  Rule: Object and list parameter values

    @unit
    Scenario: A parameter value can be any JSON object or list
      Given a run with the parameters customers [{"name": "Anna"}], project {}, ids [1, 2] and grid [[1], [null]]
      When the run's parameters are resolved
      Then every value is kept as it was sent

    @unit
    Scenario: A scenario carries object and list values as parameter defaults
      Given a scenario that declares customers with the default [{"name": "Anna"}]
      When it runs with no supplied values
      Then the run's parameters hold customers [{"name": "Anna"}]

    @unit
    Scenario: A scalar parameter still runs as before
      Given a scenario that declares loyalty_tier with the default "gold"
      When it runs with no supplied values
      Then the run's parameters hold loyalty_tier "gold"

    @unit
    Scenario: All parameter values together are capped at 64 KiB
      Given a run whose parameters serialize to more than 65,536 bytes
      When its values are read
      Then they are refused with "Parameter values are limited to 65536 bytes in total"

    @unit
    Scenario: Defaults that pass 64 KiB together refuse the run before it is scheduled
      Given a scenario whose defaults serialize to more than 65,536 bytes
      When it runs with no supplied values
      Then the run is refused with scenario_parameter_values_too_large before any job is scheduled

    @unit
    Scenario: Defaults that pass 64 KiB together are refused when the scenario is saved
      Given a scenario whose defaults serialize to more than 65,536 bytes
      When it is created or updated
      Then the save is refused with scenario_parameter_values_too_large and nothing is stored

    @integration
    Scenario: Restoring a version whose defaults pass 64 KiB together is refused
      Given an earlier version of a scenario whose defaults serialize to more than 65,536 bytes
      When that version is restored
      Then the restore is refused with scenario_parameter_values_too_large and nothing is stored
      And a version whose defaults fit the cap restores

    @unit
    Scenario: A value nested more than 32 levels deep is refused before it is read
      Given a run whose parameter project nests 33 levels of objects and lists
      When its values are read, by the platform or by the runner
      Then they are refused with "A parameter value nests at most 32 levels of objects and lists"
      And a value nested thousands of levels deep is refused the same way
      And a value nested 32 levels deep is kept

    @unit
    Scenario: An object shaped like a link is an ordinary value
      Given a run with orders [{"customerId": {"$ref": "customers[1].id"}}] and no customers
      When the run's parameters are resolved
      Then orders is kept as it was sent and the run carries no refusal

    @unit
    Scenario: Object and list values reach every connector block as params, unchanged
      Given a run with the parameters customers [{"name": "Anna"}] and ids [1, 2]
      When the setup, call and teardown blocks are called
      Then each block's params hold both values as the run resolved them

    # Object values reach a connected agent only through params; the run carries no copy.
    @unit
    Scenario: A connected agent's calls with an object parameter are accepted by the relay
      Given a connected agent and a run with the parameters loyalty_tier "gold" and customers [{"name": "Anna"}]
      When the child sends setup, a turn and teardown
      Then the relay's call schema accepts each call

    @unit
    Scenario: A connected agent's calls carry object values in params
      Given a connected agent and a run with the parameters loyalty_tier "gold" and customers [{"name": "Anna"}]
      When the child sends setup, a turn and teardown
      Then each call's params hold loyalty_tier "gold" and customers [{"name": "Anna"}]
      And each call's run holds no other copy of them

    @unit
    Scenario: The Go runner sends object values in params
      Given a connected agent and a run with the parameters loyalty_tier "gold", customers [{"name": "Anna"}] and project {}
      When the Go runner sends a turn
      Then the call's params hold loyalty_tier, customers and project
      And the call carries no other copy of them

    @unit
    Scenario: The call envelope carries JSON values in params
      Given a call envelope whose params hold loyalty_tier "gold", customers [{"name": "Anna"}] and ids [1, 2]
      When the envelope is read
      Then the params are kept as they were sent
      And a value nested more than 32 levels deep is refused, however deep it goes

    @unit
    Scenario: A connected agent reads object values from params
      Given an agent connected with the Python or TypeScript SDK
      When a setup call arrives whose params carry customers [{"name": "Anna"}], project {} and loyalty_tier "gold"
      Then setup reads all three from params unchanged

    # The connector's own code creates the test data; LangWatch never calls its API. Shown in
    # docs/agent-testing/scenario-connector.mdx and the Python example's tests in
    # sdks/python/examples/scenario-test-data; no platform test binds it.
    @integration @unimplemented
    Scenario: Setup creates the test data its parameters describe and returns the real ids
      Given a connector whose setup creates a customer for each entry of its customers parameter
      When setup runs with customers [{"name": "Anna"}]
      Then setup returns {"state": {"customers": [{"id": ..., "name": "Anna"}]}}
      And teardown deletes the customers and may return counts such as {"deleted": {"customers": 1}}

  # A test runner runs the user's own setup and teardown and reports them; the SDK never runs hooks.
  Rule: Hooks reported through the public events route

    @unit
    Scenario: The public route accepts a hooks event with the base fields and the hooks
      Given a scenario event of type SCENARIO_HOOKS_RECORDED with a batch run id, scenario id, scenario run id, timestamp and hooks
      When it is posted to /api/scenario-events
      Then the event is accepted
      And the answer is the same as for any other scenario event

    @unit
    Scenario: A hooks event is recorded through the same path as a platform run's hooks
      Given an accepted SCENARIO_HOOKS_RECORDED event
      When the ingest handler dispatches it
      Then the run's hooks are recorded with the same command a platform run uses
      And the run keeps its status, its verdict and its finish time

    @unit
    Scenario: A hooks event carries each hook's status, duration, trace, state, returned object and error
      Given a hooks event whose setup returned the state user_id "u_42" and whose teardown failed with an error
      When it is recorded
      Then the run holds the setup's status, duration, trace id and state
      And the teardown's status, duration and error

    @integration @unimplemented
    Scenario: A run reported by a test runner shows its Setup and Teardown bands
      Given a run created by a test runner and a hooks event with a setup state and a passing teardown
      When the run is opened on the run page
      Then the Setup band shows the state "u_42"
      And the Teardown band shows its duration

    @unit
    Scenario: Sending hooks again for the same run replaces the earlier record
      Given a run with a recorded hooks event whose teardown is "ok"
      When a second hooks event for the same run says the teardown "failed"
      Then the run holds only the second record
      And the run page reads "Teardown failed"

    @unit
    Scenario: Two hooks events with the same timestamp and different hooks: the later one replaces the earlier
      Given a run with a recorded hooks event whose teardown is "ok"
      When a second hooks event for the same run, with the same timestamp, says the teardown "failed"
      And it is written in a later millisecond than the first
      Then the two events are kept apart in the event log
      And the run holds only the second record
      # Two writes in the same millisecond sort by their random event ids: which one the run
      # holds is not settled.

    @unit
    Scenario: An identical hooks event sent twice is recorded once
      Given a hooks event that was accepted
      When the same event is sent again unchanged
      Then the event log keeps one hooks event for it

    @unit
    Scenario: A run whose setup failed and that has no verdict is not scored
      Given a hooks event whose setup is "failed" with an error, for a run with no verdict
      When it is recorded
      Then the run shows "Not scored" and the setup error
      And it is left out of the batch pass rate

    @unit
    Scenario: A failed teardown keeps the verdict the run already reached
      Given a run that finished with the verdict "success"
      When a hooks event reports the teardown "failed" with an error
      Then the verdict is still success
      And the run shows the teardown error and "Test data may be left behind."

    @unit
    Scenario: A hooks event with only a teardown is accepted
      Given a hooks event that names a teardown and no setup
      When it is posted
      Then the event is accepted
      And the run shows no Setup band

    @unit
    Scenario: A hooks event with an unknown hook status is refused
      Given a hooks event whose setup status is "exploded"
      When it is posted to /api/scenario-events
      Then the answer is 422 with the code validation_error
      And nothing is recorded for the run

    @unit
    Scenario: A hooks event without hooks is refused
      Given a SCENARIO_HOOKS_RECORDED event with no hooks field
      When it is posted
      Then the answer is 422 with the code validation_error

    @unit
    Scenario: A hooks event with a negative duration is refused
      Given a hooks event whose setup durationMs is -1
      When it is posted
      Then the answer is 422 with the code validation_error

    @unit
    Scenario: A hooks event without the base fields is refused
      Given a SCENARIO_HOOKS_RECORDED event with no scenarioRunId
      When it is posted
      Then the answer is 422 with the code validation_error

    @unit
    Scenario: A hooks event for a project past its monthly usage limit is refused
      Given an organization that spent its monthly allowance
      When a hooks event is posted for one of its projects
      Then the event is refused with ERR_PLAN_LIMIT and status 402
      And no hooks are recorded

    @unit
    Scenario: A hooks event that arrives before the run started is recorded, and the later run-started event fills the run
      Given a hooks event for a scenario run id no earlier event created
      When it is posted, and the run's started event is posted after it
      Then both are accepted
      And the run holds the hooks and the started event's fields and metadata
      And its metadata matches what the two events give in the other order

    @unit
    Scenario: A hook error longer than the record keeps is cut
      Given a hooks event whose setup error is longer than 1000 characters
      When it is recorded
      Then the record keeps the first 1000 characters of the error

    @unit
    Scenario: Hook state over the cap is cut and marked
      Given a hooks event whose setup state is over 64 KiB
      When it is recorded
      Then the record marks the state as too large and keeps no partial copy

    @unit
    Scenario Outline: The event types sent before the hooks event are accepted unchanged
      Given a <type> event with the fields it had before
      When it is posted to /api/scenario-events
      Then the event is accepted and handled as before

      Examples:
        | type                      |
        | SCENARIO_RUN_STARTED      |
        | SCENARIO_MESSAGE_SNAPSHOT |
        | SCENARIO_RUN_FINISHED     |

    @unit
    Scenario: The route keeps its API version when the hooks event is added
      Given the public scenario events route
      Then it is still served under the same management API version
      And an unknown event type is still refused with 422 validation_error
