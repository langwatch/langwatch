Feature: Private ClickHouse Routing

  Enterprise customers can have a dedicated ClickHouse instance for data
  isolation. The app routes reads and writes to the correct instance based
  on the organization that owns the project.

  Credentials come from environment variables, not the database. The env var
  format is: CLICKHOUSE_URL__<label>__<orgId>=<connectionUrl>
  where <label> is a human-readable customer name (ignored by code) and
  <orgId> is the organization ID used for routing.

  Background:
    Given a shared ClickHouse instance configured via CLICKHOUSE_URL
    And a private ClickHouse instance configured via CLICKHOUSE_URL__acme__org123

  # ---------------------------------------------------------------------------
  # Env var parsing
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Parse private ClickHouse URL from env var
    Given env var "CLICKHOUSE_URL__acme__org123" is set to "http://private-ch:8123/langwatch"
    When the private ClickHouse config is loaded at startup
    Then org "org123" maps to connection URL "http://private-ch:8123/langwatch"
    And the label "acme" is ignored by the routing logic

  @unit
  Scenario: Multiple private ClickHouse env vars are parsed
    Given env var "CLICKHOUSE_URL__acme__org1" is set to "http://ch1:8123/langwatch"
    And env var "CLICKHOUSE_URL__beta__org2" is set to "http://ch2:8123/langwatch"
    When the private ClickHouse config is loaded at startup
    Then org "org1" maps to "http://ch1:8123/langwatch"
    And org "org2" maps to "http://ch2:8123/langwatch"

  @unit
  Scenario: No private ClickHouse env vars results in empty map
    Given no env vars matching "CLICKHOUSE_URL__*__*" are set
    When the private ClickHouse config is loaded at startup
    Then the private ClickHouse map is empty

  # ---------------------------------------------------------------------------
  # The family is a secret (ruled 2026-09-28, ARCHITECTURE §7)
  #
  # Main's `CLICKHOUSE_URL__<label>__<orgId>` family stays as it is, so no
  # deployment changes. Each URL carries a password, so the stores declare the
  # family as one `Secret.family("CLICKHOUSE_URL__")` handle (ADR-132), resolve it
  # through the chain once at boot, and hand the routing table to the clickhouse
  # member; nothing else reads the environment, and no route URL is ever printed.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The stores parse the route family into the clickhouse member at boot
    Given CLICKHOUSE_URL__acme__org_1 names an organization's own server and CLICKHOUSE_URL is unset
    When the process opens its stores
    Then the clickhouse member exists and answers org_1 among its private routes

  @unit
  Scenario: A route entry naming no organization is skipped
    Given CLICKHOUSE_URL__acme__ is set beside a shared CLICKHOUSE_URL
    When the process opens its stores
    Then the clickhouse member answers no private route, and the warning names the variable only

  @unit
  Scenario: The migration runner reads the clickhouse member's routes
    Given CLICKHOUSE_URL__acme__org_1 names an organization's own server
    When ops' migration pass resolves an organization's dataplane
    Then org_1 answers as private and every other organization as shared

  # ---------------------------------------------------------------------------
  # Recorded private organizations (Alex, 2026-10-11; upgrade trial T7-F2, T7-F3)
  #
  # The env family was the only thing saying an organization is private, so a
  # missing variable quietly routed it to the shared server: empty reads, ingest
  # answered 200, nothing logged. Now the organization module records, in
  # Postgres, the label of each private route the first time it sees it. A
  # recorded organization whose route is later missing, or whose variable is
  # malformed, is refused with private_dataplane_unavailable (503) naming the
  # variable in its meta, never its value, and never served from shared.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A recorded private organization with its route present routes to its own server
    Given org "org123" is recorded as private with label "acme"
    And CLICKHOUSE_URL__acme__org123 is set
    When a statement is routed for one of its projects
    Then it goes to the private ClickHouse

  @unit
  Scenario: A recorded private organization whose route is missing is refused, naming the variable
    Given org "org123" is recorded as private with label "acme"
    And CLICKHOUSE_URL__acme__org123 is not set
    When a statement is routed for one of its projects
    Then it is refused with private_dataplane_unavailable naming CLICKHOUSE_URL__acme__org123 as missing
    And the shared ClickHouse is not used

  @unit
  Scenario: An organization whose route variable is malformed is refused, naming the variable
    Given CLICKHOUSE_URL__acme__org123 is set to a value that is no URL
    When a statement is routed for one of its projects
    Then it is refused with private_dataplane_unavailable naming CLICKHOUSE_URL__acme__org123 as malformed
    And the shared ClickHouse is not used

  @unit
  Scenario: An organization never recorded as private and with no route stays on the shared server
    Given org "org456" is not recorded as private and has no CLICKHOUSE_URL__ variable
    When a statement is routed for one of its projects
    Then it goes to the shared ClickHouse

  @unit
  Scenario: The organization module records a private route the first time it sees it, once
    Given CLICKHOUSE_URL__acme__org123 and DATAPLANE_S3__acme__org123 are set
    When the organization module's scheduled job runs twice
    Then org "org123" is recorded with ClickHouse label "acme" and S3 label "acme"
    And the second run changes nothing, and a later label does not replace the first

  @unit
  Scenario: A refused private organization is logged once per process, organization and kind
    Given a recorded private organization whose route is missing
    When many of its requests are refused
    Then one error line names the organization, the kind and the variable
    And each request answers 503 private_dataplane_unavailable with the variable in its meta

  # ---------------------------------------------------------------------------
  # Organization-level routing
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Org with private ClickHouse gets a dedicated client
    Given org "org123" has a private ClickHouse URL configured via env var
    When getClickHouseClientForOrganization("org123") is called
    Then the returned client connects to the private ClickHouse URL
    And no database query is made for credentials

  @unit
  Scenario: Org without private ClickHouse gets the shared client
    Given org "org456" has no private ClickHouse env var
    When getClickHouseClientForOrganization("org456") is called
    Then the returned client connects to the shared ClickHouse from CLICKHOUSE_URL

  @unit
  Scenario: Private clients are cached per organization
    When getClickHouseClientForOrganization("org123") is called twice
    Then the same client instance is returned both times

  # ---------------------------------------------------------------------------
  # Project-level routing
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Project in a private-CH org routes to the private instance
    Given org "org123" has a private ClickHouse configured
    And a project exists under org "org123"
    When getClickHouseClientForTenant(projectId) is called
    Then the returned client connects to the private ClickHouse

  @integration
  Scenario: Project in a standard org routes to the shared instance
    Given org "org456" has no private ClickHouse configured
    And a project exists under org "org456"
    When getClickHouseClientForTenant(projectId) is called
    Then the returned client connects to the shared ClickHouse

  # ---------------------------------------------------------------------------
  # Tenant-level routing
  #
  # A tenant was a project and nothing else until the grants ledger put an
  # aggregate per organization into the same event store, at which point every
  # one of its writes asked to be routed by an id no project carries. Routing
  # is per-organization either way, so both kinds resolve — and an id that is
  # neither still refuses, because a tenant nobody can place is exactly the one
  # whose data must not land on another customer's instance.
  # ---------------------------------------------------------------------------

  @integration
  Scenario: An organization is a tenant in its own right
    Given org "org123" has a private ClickHouse configured
    When a client is resolved for the tenant "org123"
    Then the returned client connects to the private ClickHouse
    And no project needs to exist for that id

  @unit
  Scenario: One directory places tenants for every process
    Given the directory the API process and the worker process each compose
    When it is asked for a project, for an organization and for a user
    Then it answers the project's organization, the organization itself, and the shared instance
    # One implementation, not one per process: the API resolved a tenant through
    # the project table alone, so an organization- or user-tenanted read that the
    # worker routed correctly was refused in the API.

  @integration
  Scenario: A tenant that names no project, organization or user is refused
    Given an id that matches no project, no organization and no user
    When a client is resolved for that tenant
    Then resolution fails with an error naming the tenant
    And the shared client is not returned

  @unit
  Scenario: An organization created after a process booted resolves on its next lookup
    Given a long-lived worker that looked up an organization before it was created
    When the organization is created and the worker looks it up again
    Then the lookup reads Postgres again and answers that organization
    # T0-F11: a refusal is never remembered, so a new tenant is never stuck unroutable.

  # ---------------------------------------------------------------------------
  # Access discipline
  # ---------------------------------------------------------------------------
  # Routing is only safe while there is one road to a client. The composition
  # root builds the connection once and everything else receives a client from
  # it, so a repository cannot reach an instance of its own choosing. What that
  # is worth is only ever visible at the servers: a repository handed the
  # routed connection writes where its tenant routes, and the other instance
  # holds nothing of it.
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A repository handed the routed connection cannot reach the other instance
    Given the composition root builds one routed connection over both instances
    And a repository that resolves its client from that connection
    When it writes for a tenant routed to the private instance
    Then the row is on the private instance
    And the shared instance holds nothing of it

  # ---------------------------------------------------------------------------
  # Admin / migration operations
  # ---------------------------------------------------------------------------

  @unit
  Scenario: getAllClickHouseInstances returns shared and all private instances
    Given the shared ClickHouse is configured
    And 2 private ClickHouse instances are configured via env vars
    When getAllClickHouseInstances() is called
    Then it returns 3 instances total
    And one has target "shared"
    And two have target set to their respective org IDs

  # ---------------------------------------------------------------------------
  # Data isolation proof
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Data written for a private-CH org does not appear in shared
    Given org "org123" has a private ClickHouse (container A)
    And the shared ClickHouse is container B
    And a project exists under org "org123"
    When a row is inserted via the routed client for this project
    Then the row exists in container A
    And the row does NOT exist in container B

  @integration
  Scenario: Data written for a standard org does not appear in private
    Given org "org456" uses the shared ClickHouse (container B)
    And org "org123" has a private ClickHouse (container A)
    And a project exists under org "org456"
    When a row is inserted via the routed client for this project
    Then the row exists in container B
    And the row does NOT exist in container A

  # ── The third tenant kind ──────────────────────────────────────────────
  #
  # A tenant was a project, then a project or an organization, and now a
  # user as well: `user_identity` keeps one aggregate per PERSON, so its
  # tenantId is a user id and every append asked the resolver a question it
  # could not answer. A user is NOT resolved into an organization on the way
  # - somebody can be in several, and picking one would put their identity
  # history on an instance chosen by accident.
  #
  # User data always lands on the shared instance. What a user-tenanted event
  # records is how somebody signs in, which is true of them before, across and
  # after every organization they belong to - so membership does not enter
  # into the routing at all.

  @integration
  Scenario: A user is a tenant in its own right
    Given a user
    When the routed client is resolved for that user as the tenant
    Then it answers the shared ClickHouse
    And the user is not resolved into any organization to get there

  @integration
  Scenario: A user in a private-dataplane organization still routes to shared
    Given a user who is a member of an organization with a private ClickHouse
    When the routed client is resolved for that user as the tenant
    Then it answers the shared ClickHouse
    And their organization's private instance is not consulted

  @integration
  Scenario: A scheduled singleton is a tenant in its own right
    Given the pseudo-tenant a scheduled process manager's single instance runs under
    When the routed client is resolved for that tenant
    Then it answers the shared ClickHouse
    And no project, organization or user is looked up to get there

  @unit
  Scenario: A read whose ClickHouse stops answering is refused as clickhouse_unavailable
    Given the private ClickHouse for "org123" drops every connection
    When a read for one of its projects runs out of retries on "read ECONNRESET"
    Then the read fails with the handled 503 "clickhouse_unavailable"
    And the dropped connection is kept as its reason
    But a ClickHouse server error is passed through unchanged

  @unit
  Scenario: A ClickHouse that comes back answers again with no restart
    Given a read refused as clickhouse_unavailable because its ClickHouse refused or dropped the connection
    When the ClickHouse answers again
    Then the next read on the same process succeeds on the same vendor client
    And no client, socket or route is kept in a failed state

  @unit
  Scenario: A read the ClickHouse server refuses as too many simultaneous queries is refused as clickhouse_overloaded
    Given the ClickHouse server refuses every read with code 202 "Too many simultaneous queries"
    When a read runs out of retries on that refusal
    Then the read fails with the handled 503 "clickhouse_overloaded"
    And the server's refusal is kept as its reason

  # ── A private ClickHouse that hangs ─────────────────────────────────────
  #
  # A connection that stops answering without closing (a stale keep-alive
  # socket, a dropped flow) never reaches the server: the driver's socket
  # timeout is the only answer. Retrying it in place held the statement slot
  # for every attempt, and every endpoint shared one statement bound.

  @unit
  Scenario: A read whose ClickHouse never answers fails once as clickhouse_unavailable
    Given the private ClickHouse for "org123" accepts the connection and never answers
    When a read for one of its projects hits the driver's socket timeout
    Then the read fails with the handled 503 "clickhouse_unavailable" after that one attempt
    And the timeout is kept as its reason

  @unit
  Scenario: A command whose ClickHouse never answers fails after one attempt
    Given the private ClickHouse for "org123" accepts the connection and never answers
    When a command for one of its projects hits the driver's socket timeout
    Then the command fails with that timeout after one attempt
    And the caller sees the driver's own error, so a batch that timed out can be halved

  @unit
  Scenario: A private ClickHouse reuses a connection only while it is fresh
    Given the private ClickHouse for "org123" sits behind a gateway that may forget an idle connection
    When the process builds the driver for that route
    Then the driver keeps a connection alive between statements
    And it drops a connection that sat idle for 1.5 seconds, checking again at every statement
    But the shared ClickHouse's driver keeps the vendor's own idle time

  @unit
  Scenario: A private route that names the shared server is warned about at boot
    Given a private route whose URL names the shared server and database, whatever its credentials
    When the process builds its ClickHouse member
    Then it logs a warning naming that organisation and its variable, never the URL
    But a route to another server or another database is not warned about

  @unit
  Scenario: A read whose route lookup is refused is still reported
    Given private routes are configured and a read's route lookup is refused
    When the read runs
    Then the refusal is counted and logged as an error outcome, as when the driver refused it
    And the caller gets the refusal unchanged

  @unit
  Scenario: A cancelled read is refused before its route is looked up
    Given private routes are configured and a read whose caller has already cancelled it
    When the read runs
    Then its statement slot refuses it at once
    And the tenant directory is not asked for its route

  @unit
  Scenario: The server and the statement bound are chosen in one order
    Given a statement that may name a tenant set, an organisation and a tenant
    When the routing driver picks its server and the client picks its statement bound
    Then both follow one order: the tenant set, then the organisation, then no tenant as shared, else the tenant

  @unit
  Scenario: A private ClickHouse that hangs leaves the shared statement slots free
    Given the private ClickHouse for "org123" never answers
    And its projects' reads fill every statement slot a target may hold
    When a project on the shared ClickHouse reads
    Then that read is admitted at once and answers
    And the private organisation's next read is refused as clickhouse_overloaded, not the shared one
    And this holds whether the statement names the organisation's project, the organisation or a tenant set
    And it holds for inserts and commands as well as reads
