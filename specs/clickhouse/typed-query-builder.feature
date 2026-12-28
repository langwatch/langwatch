Feature: A typed ClickHouse read builder renders the tenant predicate and the tenant setting from one scope

  As a repository reading tenant rows from ClickHouse
  I want to build a read from a required tenant scope and typed table descriptors
  So that the tenant predicate, the bound values and the row policy's tenant setting cannot disagree

  ADR-272, "The typed builder" and Decided 7 and 9: hand-written in packages/clickhouse-client,
  shared and braid windows, braid conditions and the held-trace semi-join stay in the builder.
  The builder only builds a statement; the client sends it. The fence's renderer is reused by
  import, so a fenced read and its built equivalent render the same text.

  # ---------------------------------------------------------------------------
  # Scopes
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A read without a tenant scope does not type-check
    Given a repository building a read
    When it calls the builder without a scope
    Then the call does not type-check
    And a scope missing at run time is refused before any text is rendered

  @unit
  Scenario: A single-tenant read binds its tenant as a parameter and as the tenant setting
    Given a read scoped to one tenant
    When it is built
    Then the tenant predicate binds the tenant as a named parameter
    And "SQL_langwatch_tenant_ids" names that tenant alone
    And the statement goes out on the reader identity

  @unit
  Scenario: A tenant-set read binds the set and names every member in the tenant setting
    Given a read scoped to a set of tenants
    When it is built
    Then the tenant predicate binds the set as one array parameter
    And "SQL_langwatch_tenant_ids" lists the same tenants comma-separated

  @unit
  Scenario: A tenant set that could widen the tenant setting is refused
    Given a tenant set that is empty, or a tenant id that is empty or carries a comma
    When the scope is built
    Then it is refused by name

  @unit
  Scenario: A proof-scoped read takes the fence's tenants for the predicate and the setting alike
    Given a proof with own projects and a shared window
    When a read scoped from it is built within its windows
    Then the tenant predicate is the fence the proof allows
    And "SQL_langwatch_tenant_ids" lists exactly the tenants the fence binds

  @unit
  Scenario: A proof-scoped read of a trace-bearing table leaves removed traces out, as the fence does
    Given a proof with own projects and a shared window
    When a read of a table carrying TraceId is built within its windows
    Then the predicate also leaves out every trace whose latest removal is not a restore
    And a single-tenant read of the same table adds no anti-join of its own: the read writes it, as a hand-written one writes withoutRemovedTraces

  @unit
  Scenario: An all-tenants read goes out on the system identity and carries no tenant setting
    Given a read scoped to all tenants with a stated reason
    When it is built
    Then the statement names the system identity
    And it carries no tenant predicate and no "SQL_langwatch_tenant_ids"

  @unit
  Scenario: An all-tenants read is refused on the reader identity
    Given a read scoped to all tenants
    When it is handed to a path that sends only on the reader identity
    Then that hand-off does not type-check
    And at run time it is refused by name

  # ---------------------------------------------------------------------------
  # Tables and values
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A column the table does not declare does not type-check
    Given a table descriptor declaring its columns
    When a read names a column the descriptor does not declare, or a column of a table outside the read
    Then the read does not type-check
    And a column of a table outside the read is refused at run time

  @unit
  Scenario: Every value is a named parameter and the only text escape is a reviewed fragment
    Given a read comparing columns with caller values
    When it is built
    Then every value is bound as a named parameter, never written into the text
    And a fragment renders only text from the reviewed allow-list, none of which names a tenant

  @unit
  Scenario: An alias named after a column the read declares is refused
    Given a read selecting a value under the name of another declared column
    When it is built
    Then it is refused as a shadowing alias

  # ---------------------------------------------------------------------------
  # The fence's features as builder operations
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A proof-scoped read that names no window treatment is refused
    Given a read scoped from a proof
    When it is built without "withinWindows" or "braided"
    Then it is refused as a read whose shared windows would never apply

  @unit
  Scenario: A proof-scoped read of a table the fence cannot window is refused
    Given a read scoped from a proof
    When it reads a table whose tenant column is not TenantId, or a table with no time column
    Then it is refused by name, before any text is rendered

  @unit
  Scenario: PREWHERE on a join is refused in every order
    Given a read with a join
    When PREWHERE is added after the join, the join after PREWHERE, or the latest version elected in PREWHERE
    Then each is refused as PREWHERE on a join

  @unit
  Scenario: A braided read applies each braid's condition under the held-trace semi-join
    Given a proof carrying a braid on a span read
    When the read is built braided, narrowed to one held trace
    Then it renders the conditions the fence renders for that proof
    And building it within plain windows instead is refused

  @unit
  Scenario: The latest version is elected inside the same fence
    Given a read over a table declaring a version column and a time column declared stable
    When it asks for the latest version
    Then it renders the key-and-version election under the fence's latest-version form
    And the election repeats the read's key and time filters and nothing else

  @unit
  Scenario: The latest-version election keeps the read's time window
    Given a read over a table declaring a version column and a time column stable per key
    When it filters on the time column, or bounds an id, and asks for the latest version
    Then the election repeats the time filter and the id bound, so it prunes the same partitions
    And a table not declaring its time column stable repeats neither

  @unit
  Scenario: FINAL is refused on a table whose sort key does not hold its tenant column
    Given a table whose sort key holds its tenant column
    When a read asks for FINAL
    Then it reads the table with FINAL
    And the same request on a table whose sort key lacks its tenant column is refused

  @unit
  Scenario: A join scopes both sides and equates their tenants
    Given a read joining two tenant tables
    When it is built
    Then each side reads under its own tenant predicate
    And the join condition equates the two sides' tenant columns

  @integration
  Scenario: Each joined tenant table matches the tenant of an earlier side no join leaves unmatched
    Given a read joining tenant tables, where a LEFT join's right side and every side of a FULL join may be unmatched and hold an empty tenant
    When it is built and sent
    Then each joined tenant table's tenant is equated with the first earlier tenant side no join leaves unmatched
    And with none, from a tenant table, with the first earlier tenant that is not empty
    And with none, from bound rows, with the scope's one tenant
    And an id with a span but no summary keeps its span, and a row only the second side of a FULL join has keeps its later sides
    And no row pairs one tenant's summary with the other tenant's span

  @unit
  Scenario: A join whose only earlier tenant sides may be unmatched is refused under several tenants
    Given bound trace ids LEFT joined to one tenant table and then joined to another, under a scope of two tenants
    When it is built
    Then the build is refused with unanchored-tenant-join
    And the same read under one tenant matches the second table with the scope's tenant

  @integration
  Scenario: Every chain of three joins returns the rows of a reference joined one tenant at a time
    Given four tenant tables whose rows leave unmatched rows on every side, two tenants sharing trace ids
    When every chain of three inner, left and full joins, from a tenant table or from bound rows, on every earlier side's trace id, is built under one tenant and under both
    Then each read returns the rows of the same join written by hand with every side filtered to one tenant, once per tenant
    And the chains the builder refuses are refused with their own refusal

  @integration
  Scenario: Built joins keep tenants apart under a scope of two tenants on 26.8
    Given ClickHouse 26.8, the reader identity, and two tenants holding the same trace ids
    When an inner join and a full join of two tenant tables are built under a scope of both and sent
    Then each row pairs a tenant's row only with the same tenant's, under the scope's setting and under every tenant's

  @integration
  Scenario: An outer filter never narrows the election of a side a join fills with defaults
    Given a LEFT join's latest-version right side, or a FROM side electing its latest version in a read holding a FULL join
    When the outer WHERE filters that side on its keys or its time column
    Then that side's election reads every version under the tenant predicate alone, and the filter stays in the outer WHERE
    And keeping only unmatched rows returns the traces with no evaluation, as it does on 26.8
    And an inner-joined side still repeats its key filters in its election

  @unit
  Scenario: A braided read refuses a SETTINGS clause anywhere in its statement
    Given a proof carrying braids, whose expiry the sender cuts the statement's time limit to
    When the read, or a derived read inside it, sets its own SETTINGS clause
    Then the build is refused with the fence's settings-under-braids refusal
    And the same read without settings builds with the proof's expiry

  @unit
  Scenario: An id bound anywhere in a joined read is refused
    Given a joined read
    When an id bound is written in its WHERE, HAVING, ON condition or selection
    Then the build is refused with id-bound-in-join

  @unit
  Scenario: A time column not declared stable stays out of the election
    Given a descriptor that does not declare its time column stable per key, as a fold's min over business time is not
    When a latest-version read filters on that time column, or bounds an id on a sort-key column
    Then the outer WHERE carries the filter and the id bound, and the election repeats the key filters only
    And asking the election to repeat that time column is refused with repeat-of-moving-time-column
    And a descriptor declaring it stable repeats both

  @unit
  Scenario: A common table expression and a UNION ALL arm inherit the read's scope
    Given a read with a common table expression and a UNION ALL arm
    When it is built
    Then every select in the statement carries the read's tenant predicate
    And a UNION ALL arm is rendered in the read's column order
    And a common table expression or a UNION ALL arm built under another scope is refused

  @unit
  Scenario: The builder renders what the fence renders for an equivalent fenced read
    Given three fenced reads: a windowed read, a braided read electing its latest version, and a read through a common table expression
    When each is built and its marker form is expanded by the fence
    Then the statement text and the bound parameters are equal

  # ---------------------------------------------------------------------------
  # The shapes the repositories issue (rp-b2 census)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A read calls only catalogued functions, binding every value
    Given a read selecting aggregates, conditional aggregates, date buckets and tuple comparisons
    When it is built
    Then each call is a function from the builder's catalogue
    And every value it passes is a named parameter bound by the function's signature
    And a constant the grammar needs as text, such as a quantile level, is refused out of bounds

  @unit
  Scenario: PREWHERE, HAVING, DISTINCT and LIMIT BY render in their clauses
    Given a read with PREWHERE conditions, a grouping with HAVING, or DISTINCT with LIMIT BY
    When it is built
    Then each renders in its own clause and the tenant predicate stays in WHERE
    And PREWHERE on a join is refused

  @unit
  Scenario: The IN-tuple election renders in WHERE, in PREWHERE or inside a join side
    Given a read asking for the latest version on its table or on a joined table
    When it is built
    Then the election reads keys and the version under the same scope
    And on a join each side elects inside its own scoped subquery

  @unit
  Scenario: A DateTime64 column is a member of bound epoch milliseconds
    Given a read testing a DateTime64 column against a list of epoch milliseconds
    When it is built
    Then the bound array of epoch milliseconds is converted to dates and the column is compared as it is

  @integration
  Scenario: A date's membership keeps partition pruning
    Given a table partitioned by month with a row in each of two months
    When a read tests a date column's membership in one listed date and is explained
    Then the plan reads only the partition holding that date

  @integration
  Scenario: A date's membership and equality agree below the millisecond
    Given a DateTime64(9) row 500 nanoseconds past a millisecond and rows exactly on it
    When one read tests membership in that millisecond and another tests equality with it
    Then both return only the rows exactly on it

  @unit
  Scenario: A selected date is typed as the text ClickHouse returns
    Given a read selecting a DateTime64 column, a DateTime column, their max, a day start, an array of dates and an epoch conversion
    When it is built
    Then the row types each date, and each element of the array, as a string and the epoch conversion as a number
    And the date still compares as bound epoch milliseconds, and a derived table's date column still takes date functions

  @integration
  Scenario: A selected date comes back as text on 26.8
    Given ClickHouse 26.8, the reader identity and rows with DateTime and DateTime64 columns
    When a read selecting the raw dates, a day start and an epoch conversion is built and sent
    Then each date comes back as the text its row type says, and the conversion as epoch milliseconds

  @unit
  Scenario: A derived table is read under its own scope and carries the predicate inside
    Given a read selecting from another read used as a table
    When it is built
    Then the inner read carries the tenant predicate and the outer read adds none
    And a derived table built under another scope is refused

  @unit
  Scenario: A self-join aliases one side and qualifies fragments by their side
    Given a read joining a table to an alias of itself and reading a reviewed fragment on each side
    When it is built
    Then each side is its own scoped subquery under its own name
    And each fragment's columns are qualified by the side it names
    And joining a table to itself without an alias is refused

  @unit
  Scenario: An ordered or limited UNION ALL orders the whole union
    Given a UNION ALL read ordered and limited, with an arm carrying its own WITH, order and limit
    When it is built
    Then the union is wrapped so its order and limit cover every arm
    And the arm is parenthesised with its own clauses
    And ordering a union by an expression rather than a selected key is refused

  @unit
  Scenario: A read by id carries the id index marker the client expands
    Given a read filtering on one id, or on a composite id
    When it is built
    Then the equality carries the id index marker naming its table, keys and parameters
    And the marker on a join read is refused

  @integration
  Scenario: Built statements return their tenant's rows under the reader's row policy on 26.8
    Given ClickHouse 26.8 with a reader whose row policy reads the tenant setting
    When join, common table expression, UNION ALL, FINAL, latest-version, derived, windowed and braided reads are built and sent
    Then each returns exactly its tenant's rows
    And each keeps another tenant's rows out by its own text when the setting lists every tenant
    And a statement sent under another tenant's setting returns no rows

  # ---------------------------------------------------------------------------
  # Server metadata
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A server-metadata read names only the allow-listed system tables
    Given a server-metadata scope stating its reason
    When it reads system.columns, system.replicas or system.server_settings, or no table at all
    Then the statement goes out on the reader identity as a metadata statement
    And it carries no tenant setting and no tenant predicate

  @unit
  Scenario: A server-metadata read naming any other table is refused
    Given a server-metadata scope
    When it names an app table, or a system table off the allow-list such as query_log, processes, mutations, query_views_log, text_log, parts or disks
    Then the read does not type-check
    And it is refused at run time
    And a tenant scope naming an allow-listed system table is refused the same way

  @integration
  Scenario: A server-metadata read runs on 26.8 with no tenant setting
    Given ClickHouse 26.8 and the reader identity
    When a server-metadata read of system.columns and a table-less read are built and sent
    Then both return their rows without a tenant setting

  # ---------------------------------------------------------------------------
  # System tables on the system identity (ADR-272, "What needs a policy-exempt identity")
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An all-tenants read names the system tables only the system identity reads
    Given an all-tenants scope stating its reason
    When it reads system.parts, system.disks, system.backup_log, system.tables or system.mutations
    Then the statement goes out on the system identity as an all-tenants statement
    And it carries no tenant setting and no tenant predicate, and every compared value is bound

  @unit
  Scenario: A system table naming other tenants is refused on every reader scope
    Given a server-metadata, single-tenant or tenant-set scope
    When it names system.mutations, system.parts or system.tables
    Then the read does not type-check
    And it is refused at run time, even when the descriptor is relabelled as server metadata
    And an all-tenants scope naming a server-metadata table or a system table on neither list is refused the same way

  @unit
  Scenario: An all-tenants read names a system table on every replica of a cluster
    Given an all-tenants scope and a plain cluster name
    When it reads system.backup_log or system.tables on every replica
    Then the text reads clusterAllReplicas over the table with the cluster a bound identifier
    And a non-plain name, a table off the system identity's list or any reader scope is refused

  @unit
  Scenario: An all-tenants read over a derived system read or a system CTE names a system table
    Given an all-tenants scope stating its reason
    When it reads from a derived read, or selects beside a CTE, whose own read names system.parts_columns
    Then the statement goes out on the system identity as an all-tenants statement, with no tenant setting
    And a derived read or CTE over bound rows alone, which names neither a tenant nor a system table, is still refused as naming no tenant table

  @integration
  Scenario: The parts lacking a table's columns, counted over a derived system read, run on 26.8 as main's raw query does
    Given ClickHouse 26.8 and a table with one part holding every listed column and one part written before a column was added
    When the count of parts lacking a listed column is built over a derived system.parts_columns read and sent as the system
    Then it returns the count main's raw text returns

  @unit
  Scenario: A constant false condition matches no row and binds nothing
    Given a read's where or a branch of an OR
    When it is cond.never()
    Then it renders as 0 = 1 with no parameter

  @integration
  Scenario: A read whose where is the constant false returns no row on 26.8
    Given ClickHouse 26.8 and two tenants' spans
    When a read of every span is built with cond.never() as its where and sent as the system
    Then it returns no row, where the same read without it returns both spans

  @unit
  Scenario: An id index's tenant listing is an all-tenants read beside its raise
    Given an id index's table name
    When its tenant listing is built
    Then it selects the index's distinct TenantId as a system statement, sent routed by target
    And a name that is not an id index's table is refused, and the api's client refuses the listing by name

  @integration
  Scenario: On 26.8 the reader cannot list what the system-table reads need
    Given ClickHouse 26.8 and a reader granted one tenant table and the three server-metadata tables, beside a table it is not granted
    When the reader reads system.parts, system.disks, system.backup_log and system.mutations
    Then each is refused as access denied
    And system.tables, which every user may read, lists the granted table and not the other

  @integration
  Scenario: The system-table reads run on 26.8 as main's raw queries do
    Given ClickHouse 26.8, two tenants' tables, a table the reader is not granted, and retention rewrites of each tenant
    When the footprint, disk, backup, held-table, mutation and id-index tenant reads are built and sent as the system
    Then each returns the rows main's raw query returns

  @unit
  Scenario: A read sets its own query-level settings but never the scope's
    Given a single-tenant read that sets max_execution_time, timeout_overflow_mode and max_threads
    When it is built
    Then its SQL ends with a SETTINGS clause naming them, and its statement settings are still the pinned settings and the tenant setting
    And a SQL_ key, a pinned key, a value that is not a finite number or a plain word, or settings on a union are refused by code

  @unit
  Scenario: A descriptor declares nested columns and every column type the migrations declare
    Given descriptors with nested columns such as "Messages.Id" and the array, map, tuple, LowCardinality, SimpleAggregateFunction, AggregateFunction, FixedString, Decimal, DateTime and Int8 types the migrations declare
    When reads over them are built
    Then each type writes the ClickHouse text its migration declares
    And a nested column is backquoted, qualified by its table in a join, and a member tested against an array or a map binds as the member's own type
    And a value compared with a wrapped type binds as the type it wraps

  @unit
  Scenario: An AggregateFunction state is read only through its merge function
    Given a rollup whose columns are AggregateFunction states
    When a read merges them with argMaxMerge, sumMerge and countMerge
    Then each renders its -Merge function and types the merged value as the state's result
    And a merge of another function's state, or a bound value compared with a state, does not compile

  @unit
  Scenario: A lambda's parameters are named by the builder and typed by the arrays it reads
    Given a read that calls arrayMap, arrayFilter, arrayExists, arrayReverseSort and mapFilter with lambdas, one nested in another
    When it is built
    Then each lambda parameter takes a name the builder gives it, distinct across nested lambdas, and is typed by the array it ranges over
    And a parameter read outside its lambda is refused by code

  @unit
  Scenario: A map's entries are rewritten by a lambda and a string is cut at bound offsets
    Given main's agent-mark read, which cuts each kept span attribute value to 256 bytes
    When a read calls mapApply over mapFilter with a lambda returning the key and substring(value, 1, 256)
    Then the lambda's parameters are named by the builder, its pair renders as a tuple, and the offset and length are bound Int64 values
    And the map is typed by the value the lambda returns, and substring keeps a nullable string nullable

  @unit
  Scenario: A conditional per-key sum is ordered by a lambda over two arrays
    Given main's agent traffic read, which keeps each agent's id and model on most spans
    When a read calls sumMapIf over array literals and arrayReverseSort with a lambda over the sum's keys and counts
    Then sumMapIf renders its keys, values and condition with every value bound
    And the sort's lambda takes one parameter per array, typed by its array, and the result is typed as the first array

  @unit
  Scenario: The census functions render with every value bound
    Given a read calling the JSON, string, date, array and parameterised aggregate functions the second census found
    When it is built
    Then every JSON key, pattern, replacement, format, unit and time zone is a bound value
    And a constant the grammar needs as text is checked inside its bounds or the build is refused by code

  @unit
  Scenario: A CAST names its type by a column type checked against the type grammar
    Given a read selecting a typed NULL, a typed empty array and a conversion
    When it is built
    Then each CAST writes the column type's ClickHouse text
    And a type whose text is not a type name with type or integer arguments, or a NULL or empty array of a type that cannot hold one, is refused by code

  @unit
  Scenario: A per-target select list reads the held column or its typed default
    Given a read selecting columns a pending ClickHouse step adds, and what the target holds
    When it is built for a target missing one of them
    Then the missing column reads as its typed default and the held one as itself
    And a default of another type than the column's does not compile
    And a default may keep the name of the column it replaces, unless that is the tenant column or a name the fence reads

  @integration
  Scenario: Nested columns, AggregateFunction merges, lambdas and bound constants run on 26.8
    Given ClickHouse 26.8, the reader identity and tables with Nested, AggregateFunction, SimpleAggregateFunction and DateTime columns
    When the second census's shapes are built and sent
    Then each returns exactly its tenant's rows, also when the setting lists every tenant
    And a JSON type, a trim character set, a date unit and a time zone sent as bound values run as constants

  @unit
  Scenario: A read bounds a nullable id or a list of ids by the id index marker
    Given a read bounding a Nullable(String) id column by one id, and another by a list of ids
    When each is built
    Then the one id renders as an equality and the list as an IN over an Array(String) parameter, each with the marker the client reads
    And an empty list is refused by code, and a column that holds no string ids does not compile

  @unit
  Scenario: Equal ids share one parameter so every id bound marker names it
    Given a read bounded by an id and a CTE or scalar subquery bounded by the same id
    When it is built
    Then both markers name one parameter, so the client looks the id up once instead of refusing mixed bounds

  @unit
  Scenario: A derived join side carries its own tenant predicate and joins on its tenant column
    Given two derived reads under the read's scope, each selecting its tenant column
    When one is joined to the other
    Then each side renders its own read with the tenant predicate inside, joined on the tenant column
    And a derived side that does not select its tenant column, one built under another scope and one the builder did not make are refused by code

  @unit
  Scenario: A CTE reads the CTEs declared before it, and no other name
    Given a read with two CTEs, the second reading the first
    When it is built
    Then each CTE body carries the tenant predicate on its own table
    And a CTE name not declared before the text that reads it is refused by code, since it would read a stored table of that name

  @unit
  Scenario: A scalar subquery reads one value under the read's own scope
    Given a read comparing a column with a scalar subquery that selects one value
    When it is built
    Then the subquery renders with the tenant predicate on its own table, under the read's scope
    And a subquery over a table of another scope, a table the scope may not read, or selecting more than one value is refused by code

  @integration
  Scenario: Nullable and listed ids, derived joins, chained CTEs and scalar subqueries run on 26.8
    Given ClickHouse 26.8, the reader identity and an evaluation table whose other tenant reuses the same ids
    When the third census's shapes are built, their id markers expanded as the client expands them, and sent
    Then each returns exactly its tenant's rows, also when the setting lists every tenant
    And a day start in a bound time zone runs as a constant

  @unit
  Scenario: A built read on a table keyed on its own tenant column passes the client's guard
    Given a descriptor whose tenant column is project_id
    When a read of it is built and sent through the client
    Then the statement names project_id as the tenant column its predicates bind, and the client's guard checks that column as it checks TenantId
    And a predicate on it bound to another tenant, beside an OR, under a NOT or written as a literal is refused

  @unit
  Scenario: A raw statement cannot borrow a built statement's tenant column
    Given the text of a built read keyed on project_id
    When it is sent as a raw statement, with or without the built statement's tenant columns
    Then the guard refuses it for a missing TenantId predicate

  @unit
  Scenario: The latest-version election repeats the read's id bounds on any column of its table
    Given a latest-version read bounded by an id on a column outside the sort key, over a table whose time column is declared stable
    When it is built
    Then the election repeats the id bound, alone of an AND's terms, naming the outer bound's parameter
    And a plain filter on a column outside the sort key stays out of the election

  @unit
  Scenario: A JSON path element may be a lambda's parameter, never spliced as text
    Given a JSON read whose path holds a lambda's parameter, a bound parameter, a key and an index
    When it is built
    Then the lambda's parameter renders as itself, the key binds as a String and the index as an Int64

  @integration
  Scenario: A repeated id bound and a JSON path from a lambda's parameter run on 26.8
    Given ClickHouse 26.8, the reader identity and tables whose other tenant reuses the same ids
    When an election repeating an id bound and a JSON path keyed by a lambda's parameter are built and sent
    Then each returns exactly its tenant's rows, also when the setting lists every tenant

  @unit
  Scenario: A latest-version read repeats the conditions on the columns it declares stable per key
    Given a latest-version read filtering a column that never changes between a key's versions, over a table whose time column is declared stable
    When the read names that column in the election's repeat list
    Then the election repeats each term reading only that column, the keys or the time column, sharing its parameters
    And terms on undeclared columns stay out of the election, and a read declaring none elects as before
    And a repeat list naming the tenant column or another table's column is refused

  @unit
  Scenario: A where condition marked outside the election filters the elected rows only
    Given a latest-version read paged by a cursor on its key and time columns, the time column declared stable
    When the cursor condition is marked inElection false
    Then the outer WHERE carries the cursor and the election elects over every version of the key
    And an unmarked cursor is repeated inside the election, as before

  @unit
  Scenario: A key tuple is a member of zipped bound arrays
    Given a lookup of span keys sent as two parallel arrays
    When the key tuple is tested against arrayZip of the two bound arrays
    Then the read renders the tuple's membership in arrayZip of two bound String arrays
    And a membership set that reads a column is refused

  @integration
  Scenario: An outer-only cursor and zipped tuple membership run on 26.8 as main's reads do
    Given ClickHouse 26.8, the reader identity and a span whose latest version moved before the page cursor
    When the page is built with its cursor outside the election and sent
    Then the span is not on the page, as main pages it, and a cursor not marked outer-only stays out too, the time column not being declared stable
    And a zipped tuple membership returns exactly its tenant's keys and prunes the primary key as the raw form does

  @unit
  Scenario: Rows zipped from bound arrays are a source that reads no table
    Given parallel bound arrays of series ids, epoch milliseconds and point ids
    When a read selects from rows zipped from those arrays
    Then each row's columns are the arrays' elements, typed by their arrays, from arrayJoin of arrayZip of the bound arrays
    And a column that is not a bound array, arrays of unequal length and a server-metadata read of the rows are refused

  @unit
  Scenario: Bound rows never stand in for a tenant table
    Given a tenant scope and a read whose only sources are bound rows
    When it is built
    Then the builder refuses it, under a single, a set and an all-tenants scope
    And a read joining the rows to a tenant read carries that read's tenant predicate and the tenant setting

  @unit
  Scenario: A derived read of bound rows joins a tenant read without a tenant equality
    Given a derived tenant read selecting its tenant column and a derived read of bound rows
    When one joins the other
    Then the join's ON holds the caller's condition alone and the tenant side keeps its predicate in its own subquery
    And a derived tenant read that drops its tenant column is still refused as a join side

  @unit
  Scenario: A UNION ALL arm keeps its own order and LIMIT BY under its own scope
    Given a union whose second arm is ordered and limited to one row per series
    When it is built
    Then the arm renders its ORDER BY and LIMIT 1 BY inside its own parentheses
    And each arm carries the tenant predicate, the statement carries the tenant setting, and the client's tenant guard passes it

  @integration
  Scenario: The metric successor seek runs on 26.8 as main's raw query does
    Given ClickHouse 26.8, the reader identity and metric_data_points created by its goose migration, another tenant reusing the series ids
    When the successor seek is built from bound span rows, a derived points read and an ordered union arm, and sent
    Then it returns the rows the test pins as main's result, also when the setting lists every tenant

  @unit
  Scenario: A latest-version read elects on the column its engine replaces by
    Given a table whose engine replaces by StartTime while its descriptor's version column is UpdatedAt
    When the read elects its latest version naming StartTime as the version
    Then the election takes the max of StartTime over the descriptor's keys, under the same tenant predicate
    And a read naming no version elects on the descriptor's version as before
    And a version naming the tenant column or another table's column is refused

  @unit
  Scenario: An election keys on the tenant column when the sort key leaves it out
    Given a tenant table whose descriptor's sort key does not name its tenant column
    When a read asking for the latest version is built
    Then the election's key tuple and GROUP BY start with the tenant column, named once

  @integration
  Scenario: An election under several tenants elects each tenant's own latest version
    Given ClickHouse 26.8, the reader identity and two tenants holding the same span key, one with a newer version
    When a read under both tenants elects through a descriptor whose sort key leaves the tenant out
    Then each tenant's own latest versions come back and neither hides the other's

  @integration
  Scenario: An election on a named version column runs on 26.8 as main's read does
    Given ClickHouse 26.8, the reader identity and a span with two versions sharing its latest StartTime
    When the read elects on StartTime and is sent
    Then both versions come back with the span's other keys, as the test pins main's result, and an older StartTime does not

  @unit
  Scenario: An array literal of typed expressions shares one element type
    Given expressions of one value type, such as a column and an if of bound strings
    When a read selects an array literal of them
    Then it renders array(…) of the elements, and a lambda over it binds a compared value as the elements bind
    And elements binding as two types and an empty literal are refused, and mixed value types do not compile

  @unit
  Scenario: Conditions are Bool expressions outside a read's callback, binding their values
    Given equalities, prefix tests and their OR written outside a where, having or selection callback
    When they form a lambda body, an if's condition, a selected value or a where callback's term
    Then each value binds as a parameter the way its left side binds, a lambda parameter included
    And a value against a lambda parameter with no binding is refused rather than written as text
    And a condition over a column of a table the read does not read does not compile and is refused at build

  @unit
  Scenario: Trace's LangWatch signals read binds every value and passes the tenant guard
    Given each span's attribute keys read once in a derived read of its latest version
    When the signals are selected as arrayFilter over an array literal of one if per bucket
    Then the statement holds no string literal: every key, prefix and bucket name is bound
    And it carries the tenant predicate and setting, and the client's tenant guard passes it under a single and a set scope

  @integration
  Scenario: Trace's LangWatch signals read runs on 26.8 as main's raw query does
    Given ClickHouse 26.8, the reader identity, spans whose keys fill each bucket, a span whose latest version drops its signal, and another tenant holding every key
    When the signals read is built from an array literal and conditions, and sent
    Then it returns the rows the test pins as main's result, also when the setting lists every tenant

  @unit
  Scenario: An approximate distinct count takes one or more expressions of any type
    Given a read counting distinct trace and span id pairs, as main's model usage stats do
    When it selects uniq of both columns, and of one string or numeric column
    Then each renders uniq of every expression given, counted as a UInt64
    And a count over a column of a table the read does not read does not compile and is refused at build

  @unit
  Scenario: uniqExact counts distinct tuples of several arguments
    Given session-groups' count of distinct tenant and conversation pairs over the latest trace versions
    When it selects uniqExact of the tenant column and the conversation attribute
    Then it renders one uniqExact call of both, under the reader's tenant setting
    And the one-argument form renders as before, and a call with no argument does not compile

  @unit
  Scenario: A keyset over aggregates pages in HAVING
    Given session-groups' rollup grouped by tenant and conversation, sorted by an aggregate
    When a cursor holds the last sort value, conversation and tenant
    Then HAVING compares the aggregate, and on a tie the tuple of the group keys with the bound cursor values
    And without a cursor no HAVING renders

  @unit
  Scenario: A tuple is looked up in CTEs standing for a UNION DISTINCT
    Given session-groups' membership of a trace branch and a log branch, which main reads as IN of a UNION DISTINCT
    When each branch is a CTE of tenant and session and the tenant and conversation tuple is looked up in either
    Then each CTE renders under the tenant predicate and the two lookups are ORed
    And a tuple looked up in a CTE of other values does not compile

  @unit
  Scenario: A latest-version read elects on a tuple of its columns, one row per key
    Given instant-eval's runs, whose latest version is the tuple of WrittenAt, AcceptedAt or the epoch, and LastEventId
    When the read elects on that tuple and takes LIMIT 1 BY the run
    Then the tuple renders in the key tuple and under max, its constant bound once, then LIMIT 1 BY RunId
    And a tuple reading the tenant column, or no column, is refused

  @unit
  Scenario: A select reads the columns its target holds and a day window off now()
    Given evaluation-runs' attempt columns, which a target may lack, and its seven-day window
    When the read selects each through heldOr and filters ScheduledAt at subtractDays of now() by seven
    Then a target holding them reads the columns, one lacking them reads each typed default
    And the day window and trace repeat in the election, and a fractional or negative day count is refused

  @integration
  Scenario: Trace's remaining reads return main's rows on 26.8
    Given ClickHouse 26.8, the reader identity, unmerged versions, another tenant's rows, and an evaluation-runs target without the attempt columns
    When session-groups' count, page, and membership, instant-eval's run dating and evaluation-runs' attempts are built and sent
    Then each returns the rows the test pins as main's result, in main's order where main orders them

  @unit
  Scenario: A braid's compiled condition is a plain condition binding every key and literal
    Given trace braid's activity, marked-span and owner-count reads, each a braid's window and compiled condition
    When the condition is a term of argMax, countIf, AND, OR or NOT, or a selected value, not only through braided()
    Then every key, literal and Verified() reader is a parameter under the condition's own prefix, and no literal is text
    And a condition rendered twice reuses its parameters, a table lacking a column its terms read is refused, and a join refuses it

  @unit
  Scenario: An ARRAY JOIN over a sample is arrayJoin in a derived read
    Given trace braid's attribute keys, which main reads with ARRAY JOIN mapKeys over a limited sample
    When the sample is a derived read and arrayJoin of its keys a second
    Then the key is joined once, filtered, grouped and ordered outside, and the sample limited inside

  @integration
  Scenario: Trace braid's reads return main's rows on 26.8
    Given ClickHouse 26.8, the reader identity, a span whose latest version leaves the braid, a span outside a braid's window, and another tenant's spans
    When the owner activity, the marked spans and the attribute keys are built and sent
    Then each returns the rows the test pins as main's result, in main's order where main orders them

  @unit
  Scenario: A set subquery tests membership under the read's own scope
    Given analytics' and the trace filter's membership of a trace in another table's keys, which main writes as IN (SELECT …)
    When the read tests the tenant and trace tuple within a span read built from the same start
    Then it renders main's IN (SELECT …), the inner read carrying its own tenant predicate and sharing the read's parameters
    And an inner read started under another scope, one of no tenant table, or one selecting the wrong width is refused, and an empty filter renders 1 = 1

  @unit
  Scenario: A FULL OUTER JOIN matches tenants before the caller's key
    Given analytics' metric reads grouped by one key, which main joins with FULL OUTER JOIN
    When each is a derived read keeping its tenant column and the second is full-joined to the first
    Then it renders FULL OUTER JOIN, the two tenant columns matched before the caller's key
    And a side dropping its tenant column, a side of bound rows, or a side built under another scope is refused

  @unit
  Scenario: Zoned interval buckets, percentile variants and addDays render as main writes them
    Given analytics' timeseries buckets, percentiles, day offsets, token sums, RAG document paths and log comment
    When they are built with toStartOfInterval of a unit and zone, quantileExact and its array forms, addDays, toUInt64OrZero and getSubcolumn of Array(JSON)
    Then each width, zone, day count and path is bound and each quantile level is a checked constant
    And a width of two units or a fraction, a negative day count, and a quote in a setting are refused

  @integration
  Scenario: Analytics' and the trace filter's shapes return main's rows on 26.8
    Given ClickHouse 26.8, the reader identity, and another tenant's spans sharing trace ids
    When the set subquery, the full join, the zoned buckets, the percentiles, the day offset, the token sum and the JSON paths are built and sent
    Then each returns the rows the test pins as main's result, under the tenant's setting and under every tenant's
    And an unscoped subquery admits the other tenant's keys where the built set does not

  @unit
  Scenario: A scope-generic caller reads a tenant table without a cast
    Given a filter compiler typed over any reader scope, as trace's is
    When it starts a read or a set subquery from a tenant table
    Then the table is accepted without a cast, as it is for a concrete reader scope
    And a start whose scope may be server metadata still refuses a tenant table

  @unit
  Scenario: A negated set subquery writes NOT IN and keeps the inner predicate
    Given main's negated filters, which write left NOT IN (SELECT …)
    When the read tests membership with within, negated
    Then it renders NOT IN, the inner read carrying its own tenant predicate unnegated, and the tenant guard accepts it where NOT (… IN (SELECT …)) is refused
    And under a proof the inner read holds the share's windows on its own time column, an inner read naming no window treatment is refused, and what within refuses stays refused

  @integration
  Scenario: A negated set subquery keeps tenancy on 26.8
    Given ClickHouse 26.8, the reader identity, and another tenant's spans on the same trace ids
    When a negated set subquery is built and sent, single-tenant and under a proof with a share window
    Then it returns only the tenant's own traces without a matching span, under the tenant's setting and under every tenant's
    And a span outside the share's window does not decide whether a shared trace matches
