Feature: Every catalogued Postgres model is queryable through LangWatchQL

  As a LangWatch project member or API client using the LangWatchQL query door
  I want every Postgres model the catalog explicitly lists to be a view my project can query
  So that a topic name, a dataset size, or an alert count is as reachable as a trace, and no model is exposed unless it is deliberately listed

  Issue: #8207, #8258.

  # The ClickHouse half of the catalog works the same way: catalog/lwqlViews.ts
  # lists every ClickHouse table with an explicit defineCatalogTable call, and a
  # table not listed is not queryable. This feature is the Postgres half:
  # catalog/postgresViews.ts lists every model with an explicit defineCatalogModel
  # call. There is no derivation over the manifest and no skip list — a model not
  # listed is simply not in the catalog (see catalog-inclusion.feature).
  #
  # Bound by the per-model builder in catalog/defineCatalogModel.ts and its tests.

  Background:
    Given the LangWatchQL Postgres catalog listing every catalogued model

  Rule: A listed model becomes a view, built from its own schema

    @unit
    Scenario: A model with a project column becomes a view without a hand-written definition
      Given a Prisma model that carries a projectId column and is listed in the catalog
      When the catalog builds its entry
      Then a view named after the model in snake_case exists in the catalog
      And its projectId column is exposed as TenantId
      And every other column is listed explicitly, PascalCase by convention

    @unit
    Scenario: A hand-written view is an override on the derived default, not a second definition
      Given the annotations, projects, prompts, prompt_versions, experiments and batch_evaluations views
      When the Postgres catalog is derived
      Then each of them is produced by the derivation with its override applied
      And no view is defined twice

  Rule: The tenant predicate follows the model's scope

    @unit
    Scenario: A project-scoped model maps straight to the caller's tenant
      Given a model whose tenant column is projectId
      When a caller queries its view
      Then only rows whose projectId is the caller's tenant are returned

    @unit
    Scenario: An organization-scoped model fans out to one row per project
      Given a model whose tenant column is organizationId
      When the Postgres catalog is derived
      Then the view joins through the organization's teams to their projects and emits one row per project as TenantId
      And the fan-out is the same shared helper for every organization-scoped model

    @integration
    Scenario: An organization-scoped view never shows another organization's rows
      Given two organizations, each with a project and a gateway virtual key
      When a caller in the first project queries the virtual_keys view
      Then they see only keys belonging to their own organization

    # tasks#1212: the fan-out above emits the row once per project, so a query
    # over two sibling projects would see an organization's budget twice.
    @integration
    Scenario: An organization-level row is counted once in a multi-project query
      Given an organization with two projects and one gateway budget with a known limit
      When a caller who can read both projects sums the budget limit and counts budgets in one query over both
      Then the sum equals the budget's own limit
      And the count is one

    @integration
    Scenario: A single project still reads its organization's row once
      Given an organization with two projects and one gateway budget with a known limit
      When a caller queries each project on its own, summing the budget limit and counting budgets
      Then each read's sum equals the budget's own limit
      And each read's count is one

    # tasks#1212: the view keeps the copy under the lowest project id, so TenantId names that project.
    @integration
    Scenario: A multi-project read filters and groups an organization-level row under the lowest project only
      Given an organization with two projects and one gateway budget with a known limit
      When a caller who can read both projects filters and groups the budget by TenantId in queries over both
      Then filtering on the lower project id reads the budget once
      And filtering on the other project's id reads no budget
      And grouping by TenantId puts the budget once under the lower project id and nowhere else

    # The collapse sorts every copy and no filter passes it, so it runs only where copies repeat.
    @unit
    Scenario: A read over several projects keeps one row per entity of a fanned-out view
      Given a model whose tenant column is organizationId or teamId
      When a statement reading its LangWatchQL view is scoped for a key set of more than one project
      Then that reference keeps one row per primary key, the lowest project's that the read admits
      And a project-scoped view in the same statement is read as written

    # Sending it unscoped would count shared rows once per project under a note saying otherwise.
    @unit
    Scenario: A multi-project read of a fanned-out view that no longer parses is refused
      Given a model whose tenant column is organizationId or teamId
      When a statement reading its LangWatchQL view that the parser cannot read is scoped for more than one project
      Then the scope refuses the statement instead of sending it without the collapse

    @unit
    Scenario: A single-project read of a fanned-out view carries no collapse
      Given a model whose tenant column is organizationId or teamId
      When its LangWatchQL view is rendered, or a statement reading it is scoped for one project
      Then neither the view nor the statement sorts or limits its rows by key

    # tasks#1212: a TenantId filter or GROUP BY would otherwise miss a shared row without a word.
    @unit
    Scenario: A multi-project read of a collapsed view says where shared rows sit
      Given a caller who reads two projects
      When they run a statement reading a view whose team- or organization-level rows are kept once
      Then diagnostics holds one SHARED_ROWS_UNDER_LOWEST_PROJECT entry that names no project
      And a single-project read, or one reading no such view, carries no such entry

    @unit
    Scenario: A fanned-out view keyed on its scope field keeps its fan-out
      Given an organization-scoped model whose primary key holds organizationId
      When its LangWatchQL view is derived
      Then the view names no entity key, so no step collapses its rows
      And the same model keyed by id alone names that id as its entity key

    # tasks#1212: collapsing keeps one copy per key, so the key must name one row in its table.
    @unit
    Scenario: A fanned-out view collapses only on a key that names one row in its table
      Given every view in the catalog that collapses its fan-out
      When its entity key is compared with its model's primary key
      Then the entity key is the whole primary key
      And the primary key holds no organizationId, teamId or projectId

    @unit
    Scenario: A team-scoped model fans out to one row per project in the team
      Given a model whose tenant column is teamId
      When the Postgres catalog is derived
      Then the view joins through Team.projects and emits one row per project as TenantId
      And the fan-out uses the same shared helper as the organization scope

    @unit
    Scenario: A model without a tenant column is reached through a declared parent
      Given a model with no tenant column but a declared parent path to a tenant-scoped model
      When the Postgres catalog is derived
      Then the view exists and takes its TenantId from the parent
      And the model does not need a skip entry

    # A parent chain is followed to its end: only a team or organization at the end fans out.
    @unit
    Scenario: A row reached through a project-scoped parent is not fanned out
      Given a model with no tenant column whose declared parent is project-scoped
      When the Postgres catalog is derived
      Then its grain is one row per its own key, with no TenantId in the key
      And a key of more than one column is written in parentheses, as every composite grain is
      And no read collapses its rows
      And a model whose parent chain ends at an organization still collapses

    @unit
    Scenario: A model with more than one tenant column uses the narrowest
      Given a model that carries both organizationId and projectId
      When the Postgres catalog is derived
      Then TenantId comes from projectId
      And no organization fan-out is applied

  Rule: Safe defaults strip what a caller must never see

    @unit
    Scenario: Secret material is stripped from every derived view
      Given a model with a column whose name matches apiKey, secret, token, or ends in Hash or Key
      When the Postgres catalog is derived
      Then that column is absent from the view
      And a column ending in Id is not treated as a key

    @unit
    Scenario: A content column is gated, not dropped
      Given a model with a JSON or free-text body column named in the content-gating list
      When a caller without content access selects that column
      Then the query is refused with the GATED_COLUMN rule
      And a caller with content access reads it

    @unit
    Scenario: LWQL reads a template's OTTL rules only with aiTools:manage
      Given the derived ingestion templates view
      When a caller without aiTools:manage queries it
      Then the OTTL rules column is not readable

    @unit
    Scenario: Identity tables are skipped and person columns stay opaque
      Given the User, Team and Organization models
      When the Postgres catalog is derived
      Then none of them has a view
      And a userId column on any other model is exposed as an opaque id with no join to a person

    @unit
    Scenario: A catalogue entry exposing a stripped column fails the build
      Given a catalogue entry that exposes a secret-, email- or binary-named column, even renamed
      When the Postgres catalog is derived
      Then the build is refused naming the column

    # ADR-232 decision 12 (Decided) removes shared chats once a second product owner confirms it;
    # the replacement is under @pending-signoff in team-conversation.feature.
    @unit @integration
    Scenario: Per-user visibility is enforced at the approved view
      Given a Langy model whose application repository restricts reads to the caller's own or shared conversations
      When the Postgres catalog derives that model's view
      Then the approved view carries a rowFilter referencing the base alias
      And two conversations in the same project, one private and one shared
      And a caller who queries the view sees only the shared conversation's rows
      And the private conversation's ids and message content never appear

  Rule: Everything derived is discoverable

    @unit
    Scenario: The catalog ground truth lists every derived view
      Given the derived Postgres catalog
      When the columns manifest is regenerated from the code catalog
      Then every derived view and its columns appear in it
      And a stale ground truth fails the check that compares them

    @integration
    Scenario: The self-describing catalog output names every derived view
      Given a caller with an API key for a project
      When they ask the LangWatchQL door to describe itself
      Then every derived Postgres view is listed with its columns

    @unit
    Scenario: The schema's example query for a dataset without a time column is runnable
      Given a derived model with no CreatedAt and no DateTime64 column, so its time column is an opaque key
      When the LangWatchQL schema publishes that dataset's example query
      Then the example has no WHERE clause comparing the time column to a date
      And the example orders by the time column instead

    @unit
    Scenario: A model with no timestamp column advertises no time column
      Given a Prisma model that carries no DateTime64 or CreatedAt column
      When the Postgres catalog is derived
      Then the model's timeColumn is undefined
      And queries cannot filter by time on that model

    @unit
    Scenario: A model with a CreatedAt column keeps it as the time column
      Given a Prisma model that carries a CreatedAt column
      When the Postgres catalog is derived
      Then the model's timeColumn is set to CreatedAt
      And queries can use CreatedAt to filter by time window

  Rule: A Postgres date reads as the date Postgres holds

    Postgres stores a Prisma DateTime as timestamp(3) or timestamptz(3).
    ClickHouse's PostgreSQL engine reads either one at the wrong scale into a
    DateTime64(3) column, as a date in the year 2299, and correctly into a
    DateTime64(6) column. Issue: langwatch/tasks#958.

    @unit
    Scenario: The engine table reads a date at the scale Postgres stores it
      Given a Postgres-backed view with a DateTime64(3) column, nullable or not
      When its PostgreSQL-engine table statement is built
      Then that column is declared DateTime64(6) on the engine table
      And every other column keeps its catalogue type

    @unit
    Scenario: The view still shows millisecond dates
      Given a Postgres-backed view with a DateTime64(3) column
      When its LangWatchQL view statement is built
      Then the view casts the engine column back to the catalogue type
      And a column of any other type is projected unchanged

    @integration
    Scenario: Every date on every Postgres-backed view equals the Postgres value
      Given every Postgres-backed view provisioned over seeded rows
      When a project reads each of its date columns
      Then every date equals the value Postgres holds, to the millisecond
      And none reads as a date in the year 2299

    @integration
    Scenario: A date filter compares against the real date
      Given a project created in March 2026
      When the project counts its projects created from June 2026 against a date it reads from another table
      Then it counts none

    @integration
    Scenario: Re-provisioning replaces an engine table declared at the old scale
      Given a Postgres-backed view whose engine table still declares DateTime64(3)
      When provisioning runs the current engine-table and view statements
      Then the engine table declares DateTime64(6)
      And the view reads the date Postgres holds

  Rule: Topics are the proving slice

    @integration
    Scenario: Traffic by topic name
      Given a project with traces assigned to topics
      When a caller runs SELECT t.TopicName, count() FROM traces JOIN topics t ON traces.TopicId = t.TopicId GROUP BY 1 LIMIT 50
      Then they get one row per topic with its name and trace count
      And only their own project's topics appear

    @unit
    Scenario: Topic clustering internals are not exposed
      Given the derived topics view
      When its columns are listed
      Then Centroid, EmbeddingsModel and P95Distance are absent
      And TopicId, TopicName, ParentTopicId and TenantId are present

  Rule: Re-provisioning converges an already-provisioned installation

    @integration
    Scenario: Re-provisioning an upgraded installation converges the approved views
      Given a Postgres view already provisioned in a column order the current catalog no longer matches
      When provisioning runs the current approved-view and reader statements against that same database
      Then no error occurs
      And the view's columns match the derived catalog's order
      And the reader role can still select from it

    # ADR-157: views no longer collapse shared rows; only a full converge replaces a view body.
    @unit
    Scenario: The release that keeps shared rows once per read re-provisions the views on upgrade
      Given the image's code step list
      When a worker starts on an installation whose ledger lacks analytics:reprovision-lwql-shared-row-views
      Then the worker is behind on that blocking step and runs the upgrade
      And the run ends with the LangWatchQL provisioning reconciler
      And the step itself writes nothing, on every run

    @integration
    Scenario: An install upgraded from views that collapsed shared rows reads the new view bodies
      Given an installation whose gateway_budgets view still ends in ORDER BY its key LIMIT 1 BY its key
      When the upgrade's LangWatchQL provisioning runs, and runs a second time
      Then gateway_budgets and every other PostgreSQL-backed view hold no LIMIT 1 BY
      And the second run succeeds and leaves every view body as the first left it
      And an organization-level budget two projects share reads as one row before the first run and as one row per project after each run

  Rule: A read of a Postgres view takes no table modifier

    # The view's PostgreSQL engine table refuses FINAL with ILLEGAL_FINAL, and the
    # view already keeps one row per key, so neither modifier adds anything.
    @unit
    Scenario: FINAL or SAMPLE on a PostgreSQL-resident view is refused with a clear message
      When ana runs a statement that reads a Postgres view with FINAL or SAMPLE
      Then the run is refused saying FINAL and SAMPLE cannot be used on this read
      And no statement reaches the store

    @unit
    Scenario: A pass over a PostgreSQL-resident view with FINAL is refused too
      When an instant-eval pass runs a statement that reads a Postgres view with FINAL
      Then the pass is refused saying FINAL and SAMPLE cannot be used on this read
      And no statement reaches the store

    # FINAL or SAMPLE on a subquery means nothing, whatever it reads; on a view as written,
    # a ClickHouse-resident view still takes FINAL.
    @unit
    Scenario: FINAL or SAMPLE on a subquery is refused with a clear message
      When ana runs a statement that writes FINAL or SAMPLE on a subquery, over any view or nested
      Then the run is refused saying FINAL and SAMPLE cannot be used on this read
      And FINAL written directly on a ClickHouse-resident view still runs

    # The mark keeps an older release from judging an evaluation whose query it cannot read (ADR-274).
    @integration
    Scenario: The monitors view leaves out our own query-only mark
      Given a monitor whose stored preconditions hold "traces.error is query_only" after its own
      When ana reads Preconditions from the monitors view
      Then she sees the conditions the person set, and not the mark
      And a monitor without the mark shows its preconditions as stored
