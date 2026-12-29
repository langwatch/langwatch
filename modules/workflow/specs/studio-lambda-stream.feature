Feature: Optimization studio execution on a per-project Lambda

  The hosted product runs every project's studio graph on that project's own
  function, so one tenant's code block cannot reach another's, and streams the
  engine's events back as they are produced. A self-hosted install runs the same
  graphs at a single engine address. Both are supported shapes; a deployment
  half-way between the two is not, and says so.

  @unit
  Scenario: A complete Lambda fleet configuration composes the Lambda path
    Given the deployment describes its per-project execution fleet
    When the studio's dispatch is composed
    Then studio graphs run on the project's own function

  @unit
  Scenario: A fleet naming a credentials role signs through the web identity
    Given the fleet configuration names a credentials role
    When the studio's dispatch is composed
    Then every fleet client assumes that role with the process's web-identity token
    And a static key pair the configuration also names is not used

  @unit
  Scenario: A fleet naming only a static key pair signs with those keys
    Given the fleet configuration names a static key pair and no credentials role
    When the studio's dispatch is composed
    Then every fleet client signs with that key pair

  @unit
  Scenario: A fleet naming no credentials refuses the boot
    Given the fleet configuration names neither a credentials role nor a complete key pair
    When the configuration is loaded
    Then it is refused, naming both ways to supply credentials

  @unit
  Scenario: An absent or unusable fleet configuration leaves the HTTP path
    Given the deployment names an engine address and no execution fleet
    When the studio's dispatch is composed
    Then studio graphs run at that address

  @unit
  Scenario: A deployment with no engine at all refuses by name
    Given the deployment names neither an engine address nor an execution fleet
    When a studio run is dispatched
    Then it is refused by name rather than sent nowhere

  @unit
  Scenario: A named but unusable fleet refuses instead of falling back
    Given the deployment names an execution fleet it does not describe
    When a studio run is dispatched
    Then it is refused by name
    And it is not quietly served from the shared engine address

  @unit
  Scenario: The studio run is invoked on the project's own function
    Given a project whose studio runs on its own function
    When a studio event is dispatched
    Then the run is sent to the engine's streaming studio route
    And it carries the origin the run was started from

  @unit
  Scenario: Studio events arrive in order with the Lambda prelude stripped
    Given a project whose studio runs on its own function
    When the engine streams its events back
    Then the caller receives each event in the order it was produced
    And the caller never receives the transport's own framing

  @unit
  Scenario: A failed invocation reaches the caller as a named workflow failure
    Given a studio run whose invocation fails part way through
    When the caller reads the stream
    Then the run fails as a workflow execution failure
    And the failure carries a stable code the product has copy for

  @unit
  Scenario: A non-success status reaches the caller as a named workflow failure
    Given a studio run the engine answers with an error status
    When the caller reads the stream
    Then the run fails as a workflow execution failure
    And the engine's own explanation is carried with it

  @unit
  Scenario: A failure the caller raises while reading keeps its own type and fields
    Given a studio run whose caller rejects an event with a typed failure
    When the stream is read
    Then the same failure reaches the caller's caller, not a rewritten error event

  @unit
  Scenario: An engine event that is not JSON is logged by its length
    Given an engine that writes an event which is not JSON
    When the stream is read
    Then the run ends with an error event
    And the log holds the length of the event and not the event

  # The engine can go away under a run, for example while it is restarted or upgraded.
  @unit
  Scenario: A run the engine never received is sent again until the engine is back
    Given an engine that refuses connections while it restarts
    When a studio run is dispatched to it
    Then the run is sent again with growing waits, and its events reach the caller once
    And a run stopped meanwhile is not sent again

  @unit
  Scenario: A run whose engine stays away fails as a named workflow failure
    Given an engine that keeps refusing connections
    When every attempt to send the run was refused
    Then the run fails as a workflow execution failure

  # The page is waiting for the first word of the answer, with nothing else to show meanwhile.
  @unit
  Scenario: A prompt run in the playground does not wait for an engine that is away
    Given an engine that refuses connections
    When a member runs a prompt in the playground
    Then the run is sent once and the page is told at once that it failed

  # Stop cannot call back a run that waits, so it would still run and be paid for.
  @unit
  Scenario: A run a person started from a page does not wait for an engine that is away
    Given an engine that refuses connections
    When a member runs a workflow in the editor, or tries out an HTTP agent
    Then the run is sent once and the page is told at once that it failed

  @unit
  Scenario: A liveness probe does not wait for an engine that is away
    Given an engine that refuses connections
    When the engine is asked whether it is alive
    Then the probe is sent once and fails at once

  # A server may run without the engine: the rows of a table must not wait in turn.
  @unit
  Scenario: Once one run waited in vain, the next ones fail at once
    Given a run that waited for the engine until every attempt was refused
    When more runs are dispatched in the next 30 seconds
    Then each is sent once and fails at once
    And after a run that reached the engine, a refused run waits again

  @unit
  Scenario: A run the engine could not start says why in the engine's words
    Given a run the engine answers with an error event, closing the stream without a result
    When the stream is read
    Then the node fails with the engine's text, not with a lost connection

  # Sending it again could run the member's code twice and pay the model twice.
  @unit
  Scenario: A run whose connection is lost while it runs is not sent again and says so plainly
    Given a studio run the engine took
    When the connection to the engine is lost before the run's result
    Then the run is sent once
    And its node fails with a sentence that says the connection was lost and to run it again

  @unit
  Scenario: Cancelling the stream aborts the invocation
    Given a studio run in progress
    When the viewer stops watching it
    Then the invocation is aborted rather than left running

  @unit
  Scenario: An oversized studio payload is parked in object storage
    Given a studio graph larger than one invocation may carry
    When the run is dispatched
    Then the graph is parked in object storage and its location sent instead
    And the parked graph is dropped once the run ends

  @unit
  Scenario: An oversized studio payload with nowhere to park refuses by name
    Given a studio graph larger than one invocation may carry
    And a deployment with no object storage to park it in
    When the run is dispatched
    Then it is refused by name rather than sent over the invocation limit

  @unit
  Scenario: Every per-project function carries the same environment
    Given the deployment describes its per-project execution fleet
    When a project's function is created or brought up to date
    Then both use the same environment, so the two cannot drift apart

  @unit
  Scenario: The code-block ceiling stays under both enclosing deadlines
    Given an operator sets the engine's code-block ceiling
    When a project's function is given that ceiling
    Then the ceiling stays under the invocation and stream deadlines that enclose it
    And an unusable value falls back to the engine's own default

  @unit
  Scenario: A project without a function gets one created
    Given a project whose studio engine has no function yet
    When a studio run resolves where to execute
    Then the function is created from the deployment's image, network and environment

  @unit
  Scenario: An existing function is brought up to the deployment's configuration
    Given a project whose function was born with a different configuration
    When a studio run resolves where to execute
    Then the function's configuration is reconciled
    And anything an operator set outside this code is left alone

  @unit @regression
  Scenario: A function resolved before the shared secret was dropped is resolved again
    Given a function resolved and cached by a release that left the engine hop's shared secret on it
    When a pod of this release reads that cached function
    Then the entry reads stale and the function is reconciled before it is invoked

  @unit @regression
  Scenario: A function AWS will not reconcile mid-update is resolved again soon
    Given a function whose configuration differs from the deployment's
    And AWS refuses the configuration update because another update is in flight
    When a studio run resolves where to execute
    Then the run still gets the function
    And the resolution is cached only for the short retry window

  @unit @regression
  Scenario: A function whose order cannot be read still loses the shared secret
    Given a function carrying the engine hop's shared secret
    And Lambda cannot return the function's tags
    When a studio run resolves where to execute
    Then the secret alone is removed, only if the function is unchanged since it was read
    And the run still gets the function when AWS refuses that removal

  @unit
  Scenario: A function never carries the NLP service's test-only staged-payload origin
    Given a function carrying NLPGO_TEST_ONLY_STAGED_PAYLOAD_ORIGIN
    When it is reconciled
    Then that variable is removed, as the engine hop's shared secret is
    And every variable this code does not manage is kept as it was

  @unit
  Scenario: A resolved function is shared across every pod through Redis
    Given a deployment that composed a shared Redis-backed function cache
    When one pod resolves a project's function
    Then every other pod reads that same function from the shared cache
    And a pod that composed no shared cache falls back to resolving on its own

  @unit
  Scenario: A staged oversized run body carries no readable secret
    Given a studio run whose body, secrets included, is over the direct invoke limit
    When the body is parked in object storage for the engine
    Then the stored bytes are sealed under a key made for this run alone
    And the key travels only in the invoke envelope and is stored nowhere
    And the engine opens the body with that key after fetching it

  @unit
  Scenario: A salted deployment sends the engine a monthly per-project cache key
    Given a deployment that set S3_KEY_SALT
    When a studio run is dispatched for a project
    Then the engine receives an X-S3-Cache-Key derived from the project, the salt and the month
    And the key is 16 lowercase letters and digits

  @unit
  Scenario: An unsalted deployment sends no cache key
    Given a deployment that left S3_KEY_SALT unset
    When a studio run is dispatched
    Then the engine receives no X-S3-Cache-Key header

  @unit
  Scenario: A run the engine's function raised on names the cause in the log
    Given a workflow run whose engine function raised, answering a gateway status
    When the failure is logged
    Then the log carries the error type the function raised, capped in length
    And the message too when the Lambda runtime raised it, capped in length
    And nothing else from the answer is logged

  @unit
  Scenario: A run whose workflow code raised logs the error type but not its message
    Given a workflow run whose own code raised an exception quoting its input
    When the failure is logged
    Then the log carries the error type
    And the exception's message is not logged

  @unit
  Scenario: A workflow result too large for one synchronous answer is the sender's to shrink
    Given a workflow run whose engine function answered that its response was too large
    When the failure is answered
    Then the caller receives a 422 with the code workflow_result_too_large
    And it is logged as a warning, not an error

  # The stop flag is read from Redis on a timer while a chunk is pending. A read
  # that failed was an unhandled rejection, and an unhandled rejection exits the
  # worker: one Redis blip killed every run on it.
  @integration
  Scenario: A stop flag that cannot be read leaves the run streaming
    Given a studio run streaming from a slow model
    When reading the stop flag fails while a chunk is pending
    Then the run is treated as not stopped and keeps streaming to its end
    And the failure is logged once as a warning, not as a crash

  @integration
  Scenario: A run stopped before its event is sent never reaches the engine
    Given a studio run whose stop was asked for while it was still being prepared
    When the prepared event is dispatched
    Then no stream to the engine is opened and no event is delivered
