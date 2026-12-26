Feature: Enterprise governance package boundary

  Rule: Governance is the Enterprise AI control plane

    @unit
    Scenario: Governance orchestrates rather than absorbs infrastructure
      Given gateway, billing, webhook, automation and audit capabilities exist
      When governance enforces an organizational AI policy
      Then governance owns the policy decision and its governance facts
      And technical execution is delegated through narrow capability ports
      And governance does not own those features' transport or persistence engines

    @unit
    Scenario: A new governance subject is deliberate
      Given modules/catalogue.json declares the subjects each module owns
      When governance source claims a subject another module owns
      Then lint reports the claim, names the owning module and offers the move
      And a file claiming only governance's own subject is left alone

  @unit
  Scenario: A pull schedule is validated portably
    Given a five-field UTC cron schedule
    When the governance contract validates it
    Then runnable schedules are accepted
    And impossible schedules are rejected

  @unit
  Scenario: Pull outcomes cannot regress the projected cursor
    Given a completed pull has advanced a source cursor
    When an older completion arrives later
    Then the projected cursor remains at the newer completion

  @unit
  Scenario: Pulled usage keeps money lossless
    Given a provider-reported decimal USD value
    When governance prices the observation
    Then the result is an exact integer nano-USD value
    And values outside the safe JSON integer range are rejected

  @unit
  Scenario: Governance owns its persona-home decision
    Given the application has loaded organization intent and governance setup state
    When the portable persona-home policy resolves the user's destination
    Then governance chooses between the governance and project homes
    And the application remains responsible for authentication and redirect transport

  @unit
  Scenario: Governance evaluates quarantine fill without owning trace storage
    Given the application supplies a governance tenant and trace-activity reader
    When governance evaluates the current quarantine fill window
    Then governance computes the per-source rate and warning threshold
    And ClickHouse access remains behind the injected trace-activity capability

  @unit
  Scenario: Anomaly rules are validated before persistence
    Given an administrator supplies an anomaly rule configuration
    When Governance creates or updates the rule
    Then the rule scope, severity, threshold and destinations are validated by the Governance contract
    And Postgres access remains behind the Governance server repository

  @unit
  Scenario: Anomaly rule reads are tenant scoped
    Given an anomaly rule belongs to one organization
    When another organization requests that rule by identifier
    Then Governance returns no rule

  @unit
  Scenario: Spend spike decisions are deterministic
    Given a valid spend spike threshold and current and baseline spend windows
    When Governance evaluates the threshold
    Then an existing open alert takes precedence over another firing
    And the decision fires only when the minimum baseline and configured ratio are met

  @integration
  Scenario: Anomaly delivery delegates network safety
    Given a fired anomaly has one or more webhook destinations
    When Governance dispatches the alert
    Then Governance signs the exact payload and applies bounded retries
    And every destination produces an auditable outcome
    And the application supplies the SSRF-safe HTTP adapter

  @unit
  Scenario: A pull source reaches the private network unless the operator blocks local calls
    Given the pull fetch is built from BLOCK_LOCAL_HTTP_CALLS and ALLOWED_PROXY_HOSTS
    When local calls are not blocked, a pull to a loopback or private address is fetched
    And when they are blocked, it is refused unless its host is on the allowlist
    And a pull to the cloud metadata address is refused either way

  @unit
  Scenario: Spend spike evaluation does not expose storage syntax
    Given an active spend spike rule targets a source or source type
    When Governance reads the current and baseline spend windows
    Then the feature passes a structured source filter to the spend capability
    And ClickHouse query syntax remains inside the application adapter

  @unit
  Scenario: Department assignments are organization scoped
    Given a department belongs to one organization
    When an administrator assigns a user, team or project to it
    Then Governance verifies the department and target belong to that organization
    And a missing target is not reported as a successful assignment
    And the department remains an accounting dimension rather than an access grant

  @unit
  Scenario: OCSF export uses a stable compound cursor
    Given Governance has OCSF events ordered by event time and event identifier
    When a security consumer requests an export page
    Then Governance returns the final event time and identifier as the next cursor
    And an organization without a Governance tenant receives an empty page
    And ClickHouse remains behind the injected event reader

  @unit
  Scenario: Ingestion template authoring is tenant safe and auditable
    Given an organization can see platform templates and its own templates
    When an administrator creates, updates, clones or archives a template
    Then Governance validates the template and applies tenant visibility rules
    And each mutation and its audit fact commit in one Postgres transaction
    And a platform template is immutable while a cross-organization template is not found

  # A template's OTTL rules are organization configuration: only a caller with
  # aiTools:manage reads them. The member list already answered them empty;
  # the single-template read on the console and the MCP get tool did not.
  @unit
  Scenario: A member reads one ingestion template without its OTTL rules
    Given an organization template carries OTTL rules
    When a member reads that template by id from the console
    Then the template answers with its OTTL rules empty
    And an administrator's read of the same template still carries the rules

  @unit
  Scenario: A project API key's MCP session never reads a template's OTTL rules
    Given an organization template carries OTTL rules
    And an MCP session opened with a project API key
    When it lists the templates and then reads that template by id
    Then neither answer carries the OTTL rules

  @unit
  Scenario: The platform ingestion template catalog reconciles idempotently
    Given retired platform template rows may remain from an earlier release
    When Governance synchronizes the current platform catalog
    Then every retired platform copy is archived and disabled
    And repeating the synchronization does not create duplicate templates

  @unit
  Scenario: Request transports reuse the process-owned Governance application
    Given the process composition root has constructed the Governance capabilities
    When a tRPC or Hono request resolves Governance setup state
    Then the transport reads the capability directly from its typed request context
    And it does not construct a service, adapter or database client for the request
    And it does not fall back to a global application lookup

  @unit
  Scenario: Contracts are transport independent
    Given a browser imports the governance contract root
    Then no server, Eventing, application, environment, or generated database module loads

  # governance-policy.service.ts

  @unit
  Scenario: A cost-attribution resolution is cached and an explicit billable tile is honored
    Given a coding-assistant cost-attribution policy already resolved once
    When the same source is resolved again
    Then the cached resolution is reused and an explicit billable tile overrides it

  @unit
  Scenario: Governance answers whether a coding-assistant source is billed
    Given an organization whose codex tile opts out of the bundled plan
    When another module asks whether a source is billed
    Then codex is billed, and every other source, or any source of another organization, is not

  @unit
  Scenario: Every governance REST family answers from the installed module
    Given the governance module is installed in a process
    When a request arrives on the project-scoped family, the CLI governance plane or a push-mode ingestion receiver
    Then each family is served by the same installed governance application
    And no family answers an unknown error because the capability its routes name was declared but never provided

  # The guided tour turns the sample panels on while it runs and puts them
  # back when it ends. Reaching into governance for the writer made one
  # module's state another module's import; the declaration publishes it.

  @unit
  Scenario: The sample-data choice is offered as a capability, not an import
    Given the guided tour needs governance's sample panels shown and then put back
    When it sets the sample choice through the capability governance declares
    Then the panels follow the choice, and forgetting it returns them to their default
    And everything already rendering a sample affordance hears about the change
    And no peer imports governance's own state to do it

  @unit
  Scenario: Asking for an agent listing without the pull pipeline is refused by name
    Given this process runs no ingestion pull pipeline
    And the organization has no source that can list agents
    When an admin asks every source for its agents
    Then the ask is refused with agent_listing_unavailable, as on main

  @unit
  Scenario: The api answers the CLI governance routes main serves
    Given governance installed over memory stores in the api role
    When a CLI presents a bearer the access-token store does not know on /api/auth/cli/budget/status
    Then the family carries main's fourteen /api/auth/cli routes
    And the route answers 401 with main's unauthorized body

  @unit
  Scenario: A personal ingestion key minted by a CLI without device metadata is named for an unknown device
    Given a CLI session that sent neither a device label nor a hostname
    When it mints a personal ingestion key for copilot_app
    Then the key is minted with the device label "unknown-device", as its login key carries
    And its name reads "Ingestion key (copilot_app, unknown-device)"

  @unit
  Scenario: An ingestion source secret is not rotated while an operator acts as another member
    Given an operator acting as a member through impersonation
    When they rotate an ingestion source's secret
    Then the rotation is refused with impersonation_cannot_mint_credential before the source is read

  @unit
  Scenario: A personal ingestion key is not minted while an operator acts as another member
    Given an operator acting as a member through impersonation
    When they install or rotate a personal ingestion key
    Then the mint is refused with impersonation_cannot_mint_credential before any key is created

  Rule: Governance-origin trace activity feeds the KPI rows and the OCSF export, as on main

    @unit
    Scenario: A governance trace's spend lands in governance_kpis
      Given a trace in the hidden governance project carrying `langwatch.origin.kind = "ingestion_source"`
      When governance reads the trace's summary
      Then one governance_kpis row keyed by tenant, source, hour and trace carries its running spend and tokens
      And a trace that is not governance-origin, names no source or has no moment writes nothing

    @unit
    Scenario: A governance trace derives one OCSF row
      Given a governance-origin trace
      When governance reads the trace's summary
      Then one governance_ocsf_events row keyed by the trace id is written
      And its severity is medium when the trace carries an anomaly alert id, informational otherwise

    @integration
    Scenario: A governance trace deleted forever loses its OCSF event and keeps its spend
      Given a governance-origin trace that cost 0.25 USD
      When it is deleted forever (GDPR) and the erasure job runs, once or again after a crash
      Then its governance_ocsf_events row is gone
      And the tenant's governance spend still counts its 0.25 USD exactly once

    @unit
    Scenario: A governance trace whose row write fails is written again without duplicate rows
      Given a governance-origin trace whose KPI row write fails
      When governance records the trace's facts
      Then the recording fails rather than dropping the trace, as main's swallowed write did
      And recording the trace again leaves one KPI row and one OCSF row

    @unit
    Scenario: A governance trace summary read that fails is re-driven without duplicate rows
      Given governance pulls governance-origin trace summaries on a schedule
      When the trace read fails
      Then the pass fails and the same traces are read again by a later pass
      And each trace still leaves one KPI row and one OCSF row

    # The pass reads on the last-update time, which is not what the trace table is partitioned
    # by, so without a bound on when a trace first occurred every pass walks every weekly
    # partition, cold storage included (#9354). A trace updated more than a week after it
    # first appeared is not re-read; its facts were written when it was last inside the bound.
    @unit
    Scenario: The governance trace facts pass bounds its read by when traces first occurred
      Given governance pulls governance-origin trace summaries for a window
      When the pass reads each tenant's pages
      Then every page asks for traces that first occurred no more than a week before the window began

    @unit
    Scenario: Governance pulls each minute's updated traces with an overlap behind the last pass
      Given the worker hosts the governance activity monitor
      When its one-minute schedule wakes
      Then one pass reads governance-origin trace summaries updated since five minutes before the last wake
      And the window ends at the wake's own schedule time, never at a read's result

    @unit
    Scenario: A spend spike fires once the spend has landed
      Given an active spend_spike rule over an organization's governance tenant
      When governance-origin spend above the rule's ratio lands in governance_kpis
      Then the next evaluation fires one anomaly alert

    @unit
    Scenario: A suspended organization's spend spike rules are passed over
      Given active spend_spike rules of an organization nobody stands in and of one somebody stands in
      When the evaluation runs
      Then no spend is read and no alert is fired for the first
      And the second is evaluated in the same pass

    @unit
    Scenario: Spend spike rules wait when their organization's standing cannot be read
      Given active spend_spike rules of an organization whose standing cannot be read and of another
      When the evaluation runs
      Then no spend is read and no alert is fired for the first until a later pass can read it
      And the second is evaluated in the same pass

    @unit
    Scenario: Spend spike rules are evaluated every five minutes
      Given the worker hosts the governance activity monitor
      When its five-minute schedule wakes
      Then one pass evaluates every active spend_spike rule

    @unit
    Scenario: A failed spend spike pass is evaluated again at the next wake
      Given a spend spike pass whose evaluation fails
      When the pass runs
      Then the pass fails rather than reporting success
      And the next wake evaluates every rule again

    @unit
    Scenario: CLI bootstrap reports the first admin's stored email as stored
      Given an organisation whose first admin has a stored email that is not RFC-valid
      When the CLI bootstrap answer is parsed
      Then the answer carries that email unchanged

  Rule: The caller's own /me usage, budget overview and CLI bootstrap are governance's

    # main's user.personalUsage, budgetOverview and cliBootstrap, served as
    # governance.* since the peer cut. personalUsage checks membership before reading.
    @unit
    Scenario: A caller outside the organization cannot read a personal usage rollup
      Given a user who is not a member of the organization
      When they read their personal usage in that organization
      Then the read is refused as not a member of the organization
      And no usage is read

    @unit
    Scenario: A member's personal usage reads their own rollup over the window they gave
      Given a member of the organization
      When they read their personal usage with a window start and end
      Then governance reads the rollup for that member over that window

    @unit
    Scenario: A member's budget overview lists their own budgets with top models when asked
      Given a member of the organization
      When they read their budget overview asking for top models
      Then governance reads the overview for that member with top models

    @unit
    Scenario: The CLI login ceremony reads the caller's own bootstrap
      Given a member of the organization
      When the CLI asks for its bootstrap
      Then governance resolves the bootstrap for that member

  Rule: Main's trace-side governance lanes are retired for one release

    @unit
    Scenario: Governance KPI and OCSF jobs the previous release queued on trace are acknowledged
      Given the previous release queued jobs under "trace_processing:reactor:governanceKpisSync" and "trace_processing:reactor:governanceOcsfEventsSync"
      When governance's activity monitor pipeline is built
      Then it tombstones both keys for one release, naming the trace-facts pull that took their work
      And a worker of the new release acknowledges those jobs with one log line instead of blocking their group

  Rule: Each pulled vendor is reached at a configured base, the real vendor unless the deployment names another

    @unit
    Scenario: A vendor base that is unset or blank reaches the real vendor
      Given the vendor base setting is unset or exported blank
      When governance builds the address of a vendor call
      Then the call goes to the real vendor

    @unit
    Scenario: A pulled vendor is reached at the base the deployment configures
      Given a vendor base setting names a URL
      When governance builds the address of a vendor call
      Then the call goes to that base and a value that is not a URL is refused at boot

    @unit
    Scenario: Databricks accepts the configured workspace base and nothing wider
      Given DATABRICKS_WORKSPACE_BASE names an origin
      When an admin saves a Genie source
      Then a workspace URL equal to that origin is accepted
      And a different origin, a path, a port change or credentials in the URL are still refused

    @unit
    Scenario: Dataverse accepts the configured environment base and nothing wider
      Given DATAVERSE_ENVIRONMENT_BASE names an address
      When an admin saves a Copilot Studio Dataverse source
      Then an environment URL equal to that address is accepted and the source reads from it
      And a different port, host or scheme, a longer path or credentials in the URL are still refused
      And with no base configured only a real Dynamics environment is accepted
      And a next-page link is followed only when it leads to the configured origin

    @unit
    Scenario: The OpenAI admin API is reached at the configured base
      Given OPENAI_ADMIN_API_BASE names a base
      When the cost report, the member list or the account lookup is read
      Then each request goes to that base

    @unit
    Scenario: The Anthropic admin API is reached at the configured base
      Given ANTHROPIC_ADMIN_API_BASE names a base
      When the usage report, the member list, the audit log or the account lookup is read
      Then each request goes to that base

    @unit
    Scenario: Microsoft sign-in is reached at the configured login base
      Given MICROSOFT_LOGIN_BASE names a base
      When a Copilot Studio source or a Microsoft listing signs in
      Then the token request goes to that base

    @unit
    Scenario: Microsoft Graph is reached at the configured Graph base
      Given MICROSOFT_GRAPH_API_BASE names a base
      When the directory, the seats or the audit log is read
      Then each request, and each next-page link it follows, stays on that base

    @unit
    Scenario: Only the configured vendor base is exempt from the local-address fence
      Given local addresses are refused
      And a vendor base names a local origin
      When a request is made to that origin
      Then it is allowed
      And a request to any other local address is still refused
