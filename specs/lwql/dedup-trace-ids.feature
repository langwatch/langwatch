Feature: An Instant Evals pass reads only the traces it holds through a latest-in-order view
  A latest-in-order view keeps each row's latest version in a subquery that ends in LIMIT 1 BY,
  and ClickHouse applies no filter of the caller's below it: a pass that wanted the thread id of
  fifty traces read every trace's attribute map. Each such view keyed by trace has a trace-ids
  twin, cut by a list of trace ids inside the subquery, and the key, sample and page passes read
  it with the traces they already hold. A subquery of trace ids in the statement's WHERE, which an
  online evaluation condition such as Tool called writes, is cut to the same traces. Why: modules/analytics/adrs/006-stock-widget-views-latest-in-order.md,
  amendment 2026-11-24.

  @unit
  Scenario: A latest-in-order view keyed by trace gets a trace-ids twin cut before LIMIT 1 BY
    Given the shipped catalogue
    When its views are provisioned
    Then traces, evaluations, trace_metrics and simulation_trace_metrics each get a twin named <view>__ids
    And the twin is its view with "TraceId IN ({lwql_trace_ids:Array(String)})" read before ORDER BY and LIMIT 1 BY, and nothing else
    And the evaluations twin, keyed by evaluation, keeps every version of each evaluation with any version on those traces
    And a view a caller's filter already reaches, such as spans, or one not keyed by trace, such as simulations, gets none

  @unit
  Scenario: Each trace-ids twin is granted to the restricted identity
    Given the shipped access model
    When it is rendered
    Then the restricted identity may SELECT from each trace-ids twin

  @unit
  Scenario: A pass statement the cut cannot change reads the trace-ids twin
    Given a pass statement with one SELECT over one twin-able view, bare, database-qualified, aliased or read with a star
    And whose result rows are the view's rows, one each, carrying the view's own TraceId
    When the pass composes its read
    Then the view is read through its twin, under the name the statement gave it

  @unit
  Scenario: A trace subquery in a pass statement is cut to the pass's traces
    Given a pass statement the cut cannot change, whose WHERE keeps traces by "TraceId IN (SELECT TraceId FROM <view> WHERE ...)" or NOT IN, under AND or OR
    When the pass composes its read
    Then the subquery's WHERE also asks for TraceId in the pass's traces
    And a subquery over a view with a twin, such as evaluations, reads that twin
    And a subquery that groups, limits, joins or has no WHERE, or whose left side is not the outer trace, is left as written

  @unit
  Scenario: A windowed pass reads the trace-ids twin inside its window
    Given a pass with a start time, which puts "(SELECT * FROM <view> WHERE ...) AS <name>" around each view it reads
    When the pass composes a read the cut cannot change
    Then the view inside the window is read through its twin, and the window stays as it was
    And a trace subquery whose view is inside a window is cut the same way
    And a window that also reads an attribute map without its restricted keys is cut the same way
    And a FROM subquery that selects columns, groups, orders, limits, joins or nests another is left as written

  @integration
  Scenario: A windowed pass returns the rows the read as written returns
    Given traces with several versions, some moved in or out of the window by the newest one, and another tenant's traces of the same ids
    When a sample, a first key page, a later key page, a later span-keyed page and a page pass run with a start time
    Then each returns exactly the rows, in the order and up to the limit, that the read as written returns
    And only the calling tenant's newest versions at or after the start time come back

  @integration
  Scenario: A windowed evaluations page reads only its own traces' runs
    Given a project with 360,000 evaluation runs
    When a page pass of 500 traces reads one evaluator's runs with a start time
    Then it answers the same rows as the read as written, through the evaluations twin
    And it uses less memory than the read as written

  @integration
  Scenario: A windowed page pass over a long history stays under the memory cap
    Given a project with 120,000 traces of 4 KB input each
    When a page pass of 500 traces runs with a start time and reads their input, under a 200 MB cap
    Then it answers exactly the page's traces from the start time on
    And it uses under 100 MB and reads a small share of the project's traces

  @integration
  Scenario: Online evaluation conditions on spans and evaluations stay well under the memory cap
    Given a project with 120,000 traces, 8 spans and 3 evaluation runs each
    When a page pass of 500 traces keeps those that called a tool, whose conversation ended, or that another evaluation labelled bad, under a 200 MB cap
    Then each answers exactly the page's matching traces
    And each uses under 100 MB and reads a small share of the project's rows
    And the same statement read without the cut reads every span of the project

  @unit
  Scenario: A pass statement the cut could change reads the view as written
    Given a pass statement that groups, aggregates, uses a window, a LIMIT, a LIMIT BY, DISTINCT, a JOIN, an ARRAY JOIN or a UNION
    And the cases that rename or drop TraceId, use a column set or transformer (COLUMNS, REPLACE, APPLY, EXCEPT, a qualified star), name the view beside its alias, shadow the view with a WITH, reference it by a three-part name, read a view with no twin, declare the key step's own parameter, or do not parse
    When the pass composes its read
    Then it reads the view as written

  @unit
  Scenario: A key or sample pass reads its keys over the trace-ids twin, cut by its page's traces
    Given a key or sample pass that projects a key column beyond the row ids
    When it runs over a statement the cut cannot change
    Then it first reads the page's row ids from the statement as written, or through the windowed twin when it bounds the time on both sides (dedup-window.feature)
    And then reads the page's keys under the same condition, order and limit, over the twin cut by those traces
    And a pass of the ids alone, a probe and a count stay one read, and a probe reads the statement as written

  @unit
  Scenario: A page pass reads the trace-ids twin cut by its own traces
    Given a page pass with the trace ids it hydrates
    When it runs over a statement the cut cannot change
    Then it reads the twin cut by those trace ids

  @unit
  Scenario: A pass reads its view as written while the trace-ids twin is not readable
    Given a deployment where the twin is not provisioned yet, or its grant has not landed
    When the twin read is refused as unavailable or as provisioning incomplete, which ClickHouse's unknown table function maps to
    Then the pass reads the same traces' keys, or the same page, from the statement as written and returns its rows
    And a refusal naming another relation, or any other refusal of the twin read, refuses the pass

  @integration
  Scenario: A trace-ids twin returns only the calling tenant's rows
    Given two tenants' traces in each twin's source table
    When the first tenant reads each trace-ids twin for every trace id the table holds
    Then only the first tenant's rows come back

  @unit
  Scenario: A caller cannot read a trace-ids twin directly
    Given a statement that names traces__ids or trace_metrics__ids by name, database-qualified, in a subquery or as a table function
    Then the validator refuses it

  @unit
  Scenario: A two-step page that loses a picked row is read again, then as one read
    Given a statement whose window moves between the two steps of a key or sample pass
    When the keys step returns other row ids than the ids step picked
    Then both steps are read again from the same cursor
    And when they still disagree the page is read as one query of the statement as written

  @integration
  Scenario: A two-step pass returns the rows the single read returns
    Given traces where some carry a newer version, with a new thread id or a time outside the window
    When a sample, a first key page, a later key page, a later span-keyed page and a page pass run over the twin
    Then each returns exactly the rows the single read of the statement as written returns
