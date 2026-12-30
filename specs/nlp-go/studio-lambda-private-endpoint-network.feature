Feature: A project's function joins its organization's private endpoint network
  Model calls from the Playground and Experiments run on the project's own
  NLP Lambda. When the organization has a private endpoint (ADR-203), the
  function must sit in the network the deployment names for that
  organization, or the call cannot connect.

  The deployment names that network per organization in
  LANGWATCH_NLP_LAMBDA_CONFIG (organization_security_group_ids). A
  function's network follows from its name alone: a project in such an
  organization runs on "langwatch_nlp-<projectId>-pe<suffix>", where the
  suffix is the first 10 hex characters of the SHA-256 of the organization
  id; every other project keeps "langwatch_nlp-<projectId>" and the shared
  network.

  Background:
    Given a Lambda fleet whose shared network is "sg-shared"

  @unit
  Scenario: A project in an organization with a bound private endpoint runs on its organization's function
    Given organization "org_acme" is named with "sg-0ac0e001"
    And "org_acme" has a bound private endpoint
    When the network for project "project_a" of "org_acme" is placed
    Then the function is "langwatch_nlp-project_a-pe" followed by the organization's suffix
    And its network is "sg-shared" and "sg-0ac0e001"

  @unit
  Scenario: A project without a bound private endpoint keeps the shared function
    Given organization "org_acme" is named with "sg-0ac0e001"
    And "org_acme" has no bound private endpoint
    When the network for project "project_a" of "org_acme" is placed
    Then the function is "langwatch_nlp-project_a"
    And its network is "sg-shared" only

  @unit
  Scenario: An organization the deployment does not name keeps the shared function
    Given "org_other" has a bound private endpoint and is not named
    When the network for project "project_b" of "org_other" is placed
    Then the function is "langwatch_nlp-project_b"
    And its network is "sg-shared" only

  @unit
  Scenario: The longest project id still fits Lambda's 64 character limit
    Given a project id of "project_" and 29 characters in a named organization with a bound endpoint
    When the network is placed
    Then the function name is at most 64 characters

  @unit
  Scenario: A malformed entry is dropped and the rest of the map is kept
    Given the map names "org_acme" with "sg-0ac0e001" and "org_bad" with "not-a-group"
    When the fleet configuration is read
    Then the fleet is configured
    And "org_bad" gets the shared network only, with an error logged
    And "org_acme" keeps its network

  @unit
  Scenario: Two organizations with the same suffix both get the shared network
    Given two named organizations whose suffixes are equal
    When the fleet configuration is read
    Then neither gets an extra network, with an error logged

  @unit
  Scenario: A configuration the running release does not know is ignored
    Given the fleet configuration carries a key this release does not read
    When it is parsed
    Then the fleet is configured as before

  @unit
  Scenario: A moved project runs on a different function
    Given project "project_a" ran on its function in "org_acme"
    When "project_a" moves to "org_other", which has no bound private endpoint
    Then its next run resolves "langwatch_nlp-project_a" with the shared network
    And the ARN cached for the "org_acme" function is not used

  @unit
  Scenario: A function is created and reconciled with its placed network
    Given the function for a placement does not exist
    When it is resolved
    Then it is created with the placement's network
    And a function whose network differs is updated to the placement's network before it is used

  @unit
  Scenario: Stopping a project's runners covers every function it may run on
    Given project "project_a" has its shared function and a function in "org_acme"
    When the project's runners are stopped
    Then both functions are reserved at 0

  @unit
  Scenario: A private endpoint that cannot be reached is named without a local address
    Given a model call bound to a private endpoint that does not answer
    When the call fails
    Then the reason says it could not connect to the private endpoint
    And it names no local proxy address or port

  @unit
  Scenario: A provider without a private endpoint that cannot be reached names no private endpoint
    Given a model call to a provider with no private endpoint, through a local proxy, that does not answer
    When the call fails
    Then the reason says it could not connect to the provider
    And it names neither a private endpoint nor a local proxy address

  @unit
  Scenario: A run whose organization the deployment does not name reads no bindings
    Given the deployment names organization "org_acme"
    When a project of another organization starts a run
    Then the run asks only whether the project belongs to a named organization
    And no bindings are read for it

  @unit
  Scenario: A run whose private endpoint scope cannot be read fails
    Given the deployment names organization "org_acme"
    And the private endpoint scope of the project cannot be read
    When the project starts a run
    Then the run fails
    And no function is created or moved for it

  @unit
  Scenario: A private endpoint function of a stopped project is stopped too
    Given the project's plain function is reserved at 0
    When its organization's function is created or resolved
    Then the new function is reserved at 0 too

  @unit
  Scenario: A plain function created after a stop on the private endpoint function is stopped too
    Given the project has only its organization's function, reserved at 0
    When its plain function is created
    Then the plain function is reserved at 0 too

  @unit
  Scenario: A refused move of a group no organization is given leaves the run working
    Given a plain function that keeps a group the map gives no organization
    And AWS refuses to move it
    When the project runs
    Then the run answers and the image and settings still land
    And a function that keeps a group the map gives an organization still refuses to answer

  @unit
  Scenario: The first function in an organization's network answers try again while it starts
    Given a new function in an organization's network that AWS takes minutes to start
    When the project runs
    Then the run waits less than 20 seconds, however slowly AWS answers each read
    And it answers that the workflow runner is still starting, before anything runs
    And a function in the deployment's own network keeps the usual wait

  @unit
  Scenario: An organization's function that already ran waits as long as a plain one
    Given a project's organization function has run for weeks
    When a configuration update makes it wait before it answers
    Then it gets the usual wait, not the short one
    And the short wait applies only right after a create or a network move
    And a run that comes back while a move is still landing answers that the runner is still starting

  @unit
  Scenario: A queued online evaluation that meets a starting runner is tried again
    Given a project's workflow runner is still starting
    When a queued online evaluation runs its workflow evaluator
    Then the evaluation goes back to the queue after a pause
    And it is not saved as failed

  @unit
  Scenario: A queued code evaluation that meets a starting runner is tried again
    Given a project's workflow runner is still starting
    When a queued online evaluation runs its code evaluator
    Then the error reaches the queue, which tries the evaluation again

  @unit
  Scenario: A queued experiment cell that meets a starting runner is tried again
    Given a project's workflow runner is still starting
    When a queued experiment run sends a cell's target, workflow or comparison to it
    Then the cell goes back to the queue, which runs it again after a pause
    And a cell whose target already ran keeps its result, so nothing runs or is billed twice

  @unit
  Scenario: A queued scenario run that meets a starting runner waits for it
    Given a project's workflow runner is still starting
    When a scenario or agent test run sends its turn to the project's workflow
    Then the turn waits for the runner and answers once it is up
    And after three minutes, counting the time of each try, it answers that the runner is still starting

  @unit @integration
  Scenario: A Studio run that meets a starting runner tells the person to try again
    Given a project's workflow runner is still starting
    When the person runs the whole workflow in Studio
    Then the error frame carries the code of the starting runner
    And the screen shows the sentence that says wait and try again

  @unit
  Scenario: A project outside the map makes no extra AWS call
    Given the map names three organizations and the project belongs to none of them
    When the project runs on its plain function, existing or created
    Then no stop of another function is read
    And a project of a named organization reads the stop of its own other function

  @unit
  Scenario: A refused or throttled stop read never fails a project outside the map
    Given AWS throttles every read of a reserved concurrency
    When a project outside the map creates its plain function
    Then the run goes on
    And an organization's function whose stop cannot be read still fails its run

  @unit
  Scenario: A resume that overlaps a run leaves nothing stopped
    Given a stopped project whose run creates or resolves one of its functions
    When a resume runs at the same time, in every order of their AWS calls
    Then no function of the project is left stopped

  @unit
  Scenario: A moved function gets its image in the same run
    Given a function in another network on an older image
    When the project's function is resolved
    Then its network is moved first
    And its image is moved after the network update has landed

  @unit
  Scenario: Another pod's network move is accepted once it has landed
    Given another pod is moving the function to the placement's network
    When this pod's own move is refused as a conflict
    Then it waits, reads the function again and answers once the network matches
    And it still refuses when the function keeps a network its name does not give it

  @unit
  Scenario: A network over Lambda's five groups keeps the shared function
    Given the shared groups and the organization's groups together pass five
    When the network for a project of that organization is placed
    Then the project keeps the shared function
    And an error is logged

  @unit
  Scenario: A group id of a length AWS never gives is dropped
    Given the map names an organization with "sg-123456789"
    When the map is read
    Then that organization gets the shared network only

  @unit
  Scenario: Resuming a project clears a function whose organization left the map
    Given a project's private endpoint function is reserved at 0
    And its organization is no longer in the map
    When the project is resumed
    Then that function is cleared too
