Feature: Data Retention service boundary

  @unit
  Scenario: Resolve retention through the scope cascade
    Given an organization retention policy exists
    When the Data Retention service resolves a project
    Then the nearest policy for each category is returned

  @unit
  Scenario: Reject invalid retention values
    When a caller sets a retention value that is not a whole week
    Then the Data Retention service rejects the mutation

  @unit
  Scenario: Default a missing removal preview
    Given a removal preview names a project data retention does not know
    When the Data Retention service previews the removal
    Then the platform default is returned

  @unit
  Scenario: Reject a missing write target
    Given a retention write names a project or team that does not exist
    When the Data Retention service resolves that scope
    Then a concrete domain or canonical dependency error is thrown

  @unit
  Scenario: A retention rule aimed at a scope that no longer exists is refused by name
    Given the organization, team or project a retention override was aimed at has been removed
    When the reader saves the override
    Then the save is refused as a missing scope
    And the reader is told to reload the page and pick a scope that is still there

  @unit
  Scenario: A second retroactive update is refused while the first is still running
    Given a retroactive retention update is already rewriting this project's rows
    When the reader starts another one
    Then it is refused as already in progress
    And the refusal lists the updates the reader can wait for or stop

  @unit
  Scenario: A retention rule a caller has no standing to write is refused by name
    Given a reader who may change their own project but not the team
    When they save an override on the team
    Then the save is refused
    And the reader is told which permission that tier asks for

  @unit
  Scenario: A retention rule saved on a free plan is refused by name
    Given an organization on the free plan
    When a reader saves a retention override
    Then the save is refused as a paid capability
    And the reader is told their projects keep the platform default until the organization upgrades

  @unit
  Scenario: A retention rule saved from a project with no organization is refused by name
    Given the project the retention settings were opened from is no longer in an organization
    When the reader saves an override
    Then the save is refused as a missing project

  @unit
  Scenario: Any paid plan may save any whole-week length from one week up
    Given an organization on any paid plan
    When the reader saves a retention of 7 days, or a custom whole number of weeks within the plan's maximum
    Then the plan does not refuse the length

  @unit
  Scenario: A paid cloud plan below Enterprise keeps data for at most one year
    Given an organization on a paid cloud plan that is not Enterprise
    When the reader saves a retention of 1 year
    Then the plan does not refuse the length
    When the reader saves a retention longer than 1 year
    Then the save is refused with the code "data_retention_length_above_plan_maximum"
    And an Enterprise plan or a self-hosted deployment is not capped at 1 year

  @unit
  Scenario: A request to keep data forever is refused by name
    Given a reader who is not a platform administrator
    When they ask to keep data indefinitely
    Then the request is refused
    And the reader is told to pick a retention length instead

  @unit
  Scenario: Resolve scope ownership through canonical services
    Given a retention rule targets a project or team
    When the Data Retention service resolves its organization
    Then a project's team comes from project's row and a team's organization from organization's row
    And neither is copied into a table data retention keeps
    And its repository reads only retention policy rows

  @unit
  Scenario: An organization or team retention rule reaches the governance project
    Given the organization holds its hidden governance project beside an application project
    When a retention rule is written at the organization or at the governance project's team
    Then the resolved policy of the governance project is invalidated too

  @unit
  Scenario: Boot supplies the platform default
    Given the process has validated its retention configuration
    When it composes the Data Retention service
    Then it injects the platform default explicitly
    And importing the contract does not read environment state

  @unit
  Scenario: Pinning a trace does not change retention
    When a trace is pinned
    Then a PinnedTrace annotation is persisted
    And no ClickHouse retention command is issued

  @unit
  Scenario: Manual pins survive share removal
    Given an auto-share pin was promoted to a manual pin
    When the share is removed
    Then the pin annotation remains

  @unit
  Scenario: Apply retention to existing project data
    Given a project has a new resolved retention value
    When the Data Retention service triggers a retroactive update
    Then it routes the mutation through that project's ClickHouse tenant
    And it updates every table belonging to the requested category

  # Stored Objects follows this fact to re-time trace media (stored-object ADR-002).
  @unit
  Scenario: Applying retention to existing data records a fact other modules can follow
    Given a project has a new resolved retention value for a category
    When the retroactive update is triggered for that category
    Then a "retention_applied_to_existing_data" fact names the project, the category and the applied days
    And no fact is recorded when the update is refused

  @unit
  Scenario: Raising or applying stored retention records the same fact
    Given a project's stored rows are raised or rewritten to its resolved retention
    When the rewrite lands
    Then a "retention_applied_to_existing_data" fact names the project, the category and the resolved days
    And a raise marks the fact as a raise, so followers never shorten what the rows still keep

  @unit
  Scenario: Two retention facts in the same millisecond are both recorded
    Given a project's traces retention is applied twice within one millisecond with different days
    When both facts are recorded
    Then each fact has its own idempotency key, and a redelivered fact keeps its key

  @unit
  Scenario: The memory and Postgres data retention repositories answer alike
    Given the same retention policies and trace pins written to each backend
    When the same reads and writes run against every backend
    Then each answers the same rows, the same absences, and never a row belonging to another organization or project

  @unit
  Scenario: Retention settings show in-flight rewrites as ClickHouse reports them
    Given a retroactive retention rewrite is still running for the project
    And ClickHouse reports its remaining parts as a 64-bit integer in text
    When the retention settings read the rewrite's progress
    Then the progress lists the rewrite with its remaining parts as a number
