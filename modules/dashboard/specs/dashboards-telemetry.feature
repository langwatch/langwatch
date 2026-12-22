Feature: Dashboards telemetry: product events and query telemetry
  As the team that ships dashboards
  I want to know who opens, builds and edits boards, and how their queries behave in prod
  So that we can see whether dashboards and Langy help, and catch slow or failing queries
  # Owner said: "I want something working on the dashboard usage/telemetry stuff in the
  # background. Can we not do that together in 1pr?"
  # Sources: langwatch/tasks#1003 (product events) and langwatch/tasks#1005 (query telemetry).
  # Every product event goes through useUiAnalytics() with the boundary "dashboards", so its
  # name reads "dashboards.<action>.<name>". Attributes never carry a raw id or any SQL.

  # ---------------------------------------------------------------------------
  # Product events (#1003)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Telemetry: opening a board sends dashboards.viewed.dashboard
    Given a member opens a stored board, or a From LangWatch board
    When its widgets have loaded
    Then "dashboards.viewed.dashboard" is sent once for that board
    And it carries dashboardKind "stored" or "curated" and the widgetCount
    And a From LangWatch board also carries its templateId

  @unit
  Scenario: Telemetry: making a board sends dashboards.created.dashboard with where it came from
    Given a member makes a board blank, from a template, as a copy of a board, or as a copy of a From LangWatch board, or from one widget picked on a From LangWatch board
    When the board is made
    Then "dashboards.created.dashboard" is sent with createdFrom "blank", "template", "duplicate", "duplicate_curated" or "widget_curated"
    And a board from a template, or from a widget picked on a From LangWatch board, also carries its templateId
    And a board that fails to be made sends nothing

  @unit
  Scenario: Telemetry: adding, saving and deleting a widget each send their own event
    Given a member changes the widgets on a board
    When a widget lands from the catalogue, the editor or a duplicate
    Then "dashboards.added.widget" is sent with addedFrom "catalogue", "editor" or "duplicate"
    When a widget's edit is saved
    Then "dashboards.edited.widget" is sent
    When a widget is deleted
    Then "dashboards.deleted.widget" is sent
    And a change the server refuses sends nothing

  @unit
  Scenario: Telemetry: deleting a board sends dashboards.deleted.dashboard
    When a member deletes a board and the server agrees
    Then "dashboards.deleted.dashboard" is sent

  @unit
  Scenario: Telemetry: asking Langy from a board sends langy.asked.question with where it was asked
    When a member puts a question to Langy from a board: a suggested question under the ask bar, or the question typed in "Add a widget"
    Then "langy.asked.question" is sent once
    And its surface is "ask_bar" or "add_widget"
    And it carries no question text
    And an empty ask from "Add a widget" counts, because the member pressed ask

  @integration
  Scenario: Telemetry: a question typed in Langy's composer sends langy.asked.question
    When a member sends a question they typed in Langy's composer
    Then "langy.asked.question" is sent once with surface "composer"
    And a question handed over from a board and sent for the member sends no second one

  @integration
  Scenario: Telemetry: applying or discarding a Langy proposal sends its outcome by kind
    Given Langy proposed a change in the panel
    When the page carries the change out, or the member discards it
    Then "langy.applied.proposal" or "langy.discarded.proposal" is sent once with the proposal's kind
    And a failed apply, or a second click on a settled proposal, sends nothing
    And a kind no handler on the page knows is sent as "other"
    And it carries no summary or payload

  @unit
  Scenario: Telemetry: a draft the app seeds in Langy sends no ask
    Given the app seeds a Langy draft by itself
    When a widget is added from the catalogue, "Edit code" opens, "Duplicate to edit" makes a copy, or a template board is made
    Then no "langy.asked.question" is sent

  @unit
  Scenario: Telemetry: changing whether a widget counts Langy traces sends dashboards.toggled.langy_traces
    Given a widget whose queries store their sources
    When a member saves the widget with Langy traces added or taken away
    Then "dashboards.toggled.langy_traces" is sent with included true or false
    And a save that leaves the sources as they were sends no toggle

  @unit
  Scenario: Telemetry: starring a board sends dashboards.favourited.dashboard
    When a member stars or unstars a board or a template and the server agrees
    Then "dashboards.favourited.dashboard" is sent with starred true or false

  @integration
  Scenario: Telemetry: every later event carries the project in scope
    Given a signed-in member in a project
    Then analytics registers projectId as a property every later event carries
    When the member moves to another project
    Then projectId changes to the new project
    When no project is in scope
    Then projectId is no longer registered

  @integration
  Scenario: Telemetry: a reload with no project in scope drops the projectId kept from before
    Given analytics kept projectId from an earlier page load
    When the app loads with no project in scope
    Then analytics unregisters projectId straight away

  # Retired in S6 by "Telemetry: boards made, moved or pinned outside a project name their owning project" in modules/dashboard/specs/dashboards-telemetry.feature.
  @integration
  Scenario: Telemetry: a board made or unpinned from Gateway or Coding agents names its project
    Given the Dashboards section in Gateway or Coding agents works in the project "Shop"
    When I make a dashboard from it, or pin or unpin one there
    Then "dashboards.created.dashboard" and "dashboards.favourited.dashboard" go out
    And each goes out with the registered projectId set to "Shop", not the page's project
    And the page's projectId is registered again straight after

  # Boards now have a home product (ADR-002, amended; dashboards-organization-area.feature).
  @integration @unimplemented
  Scenario: Telemetry: boards made, moved or pinned outside a project name their owning project
    Given "Dashboards in every product" is on
    When I make a board in the create dialog, move one, move a widget, or pin or unpin one, in the library or in a product section
    Then "dashboards.created.dashboard", "dashboards.moved.dashboard", "dashboards.moved.widget" or "dashboards.favourited.dashboard" goes out
    And each carries projectId set to the board's owning project (none for a personal board), and the home product
    And the page's own projectId, or none on an org-level page, is registered again straight after
    # Evidence: the captured events from analyticssim

  # ---------------------------------------------------------------------------
  # Engagement events: what a member does on a board after opening it
  # Sources: the owner's review of the telemetry PR, the "PR 1" rows of the event table in
  # https://github.com/langwatch/langwatch/pull/9190#issuecomment-6520995840.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Telemetry: a board view carries a one-way board key, never the board id
    When a member opens a board
    Then "dashboards.viewed.dashboard" carries a dashboardKey of 16 hex characters
    And the same board always gives the same dashboardKey
    And the dashboardKey is not the board id

  @integration
  Scenario: Telemetry: a widget on screen sends dashboards.viewed.widget once per board view
    Given a member has a board open
    When half of the widget's card first shows on screen
    Then "dashboards.viewed.widget" is sent once with widgetSource "catalogue", "langy", "code", "api", "curated" or "unknown"
    And the card showing again in the same view sends nothing more
    And a card with less than half of the widget on screen sends nothing

  @integration
  Scenario: Telemetry: picking a board period sends dashboards.changed.period
    When a member picks another range or grain on a board
    Then "dashboards.changed.period" is sent with the range and grain now in use
    And picking the range or grain already in use sends nothing

  @integration
  Scenario: Telemetry: exporting a widget sends dashboards.exported.widget
    When a member downloads a widget's rows as CSV
    Then "dashboards.exported.widget" is sent with format "csv"

  @integration
  Scenario: Telemetry: renaming a board or saving its layout sends dashboards.edited.dashboard
    When a member renames a board and the server agrees
    Then "dashboards.edited.dashboard" is sent with change "rename"
    When a member drops a widget in a new place and the layout is saved
    Then "dashboards.edited.dashboard" is sent once with change "layout"
    And a rename or layout the server refuses sends nothing

  @integration
  Scenario: Telemetry: opening the widget editor sends lwql.opened.editor
    # The widget editor is where a member writes and runs LangWatchQL: its Queries tab runs queries.
    When a member opens the editor on a new widget or a saved one
    Then "lwql.opened.editor" is sent once with widgetIs "new" or "existing"

  @integration
  Scenario: Telemetry: running a query in the widget editor sends lwql.ran.query
    When a member presses Run on a query in the widget editor
    Then "lwql.ran.query" is sent once
    And it carries no query text and no SQL

  # ---------------------------------------------------------------------------
  # Query telemetry (#1005)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Telemetry: the query log line says who ran it and how it ended
    When a LangWatchQL query runs
    Then its "LangWatchQL executed" log line carries caller, outcome and queryHash
    And a widget's run also carries its dashboardId, widgetId and templateId when it has them
    And queryHash is a keyed hash of the whitespace-normalised SQL, never the SQL text
    And its key is derived from the deployment secret, never the secret itself
    And the secret is API_KEY_PEPPER, else CREDENTIALS_SECRET, else NEXTAUTH_SECRET
    And the app refuses to start when none of the three is set
    And outcome is "ok" when rows came back and "empty" when none did

  @unit
  Scenario: Telemetry: a failed query is logged and counted with its error code
    When a LangWatchQL query is refused or fails
    Then a "LangWatchQL failed" log line carries the caller, the queryHash and the error code
    And lwql_queries_total counts it with outcome set to that error code

  # Owner asked whether we can see if, how and when customer dashboards fail; which project is enough.
  @unit
  Scenario: Telemetry: a failed query is logged at its fault's level with the projects it ran over
    When a LangWatchQL query is refused or fails
    Then its "LangWatchQL failed" line is a warning when the customer's query is at fault, such as one over its memory limit
    And it is an error when the platform is at fault, such as a timeout or an unavailable database, or when no module handled the throw
    And it stays at info when the caller hung up
    And it carries projectIds, as a list: the projects its scope resolved to, or, for a run refused before its scope resolved, the project it came from, then any project it named, each once
    And it never carries the SQL text or the error's message

  # Owner: a failure in the browser should not happen, so when one does it is reported as a real error.
  @integration
  Scenario: Telemetry: a chart or a board header action that crashes while drawing is reported as an exception
    Given a chart, an action a peer lends the board header, or a widget's sandboxed frame, throws while drawing
    And a chart's runtime may instead reject its embed, fail a run, or throw while its specification is built
    When its error boundary, the frame's error panel or the chart's failed state catches the crash
    Then the crash goes to PostHog once as an exception, not as a product event
    And it carries the surface "lwql_chart", "lwql_chart_embed" or "dashboard_widget_frame" with the board's and widget's ids where it has them, or "board_header_action" with the lender and the board
    And a frame whose own libraries (React, Recharts or the compiler) did not load reports under "dashboard_widget_frame_load", with the board's and widget's ids
    And the exception carries the trace and span ids active where it was caught, when there is one
    And its message and stack have tokens, emails and long encoded runs masked, and are cut short past a limit
    And a frame or a chart that hits the same failure again while mounted reports it once
    And only the crash's first line is sent, cut to 200 characters at a word boundary, and a repeat of the same first line is sent once
    And a chart whose specification asked to load a resource reports nothing, since the loader refusing it is the specification's own doing
    And a frame refusing the widget's own source (a compile error, no default export, a failed import) or the widget's own console error reports nothing
    And it carries no query text and no SQL
    And a widget query the server refused is not reported here, since its "LangWatchQL failed" line already counts it

  @integration
  Scenario: Telemetry: a widget that keeps crashing with new messages stops reporting after five
    Given a widget's sandboxed frame throws while drawing, with a different first line each time
    When it has been reported five times while mounted
    Then the sixth and later distinct crashes send no exception
    And a crash already reported in that mount still sends nothing more

  @unit
  Scenario: Telemetry: query metrics carry only low-cardinality labels
    When a LangWatchQL query runs
    Then lwql_queries_total counts it by caller, outcome and target
    And lwql_query_duration_seconds and lwql_rows_read record it by caller
    And no metric label carries a project, dashboard or widget id

  @unit
  Scenario: Telemetry: each caller's memory-limit count starts at zero
    Given a process that has run no LangWatchQL query yet
    When its query telemetry starts
    Then lwql_queries_total has a query_memory_exceeded series at 0 for every caller and for unnamed, on each target
    And the first query over its memory limit raises its caller's series on its target to 1, never a series of its own

  # langwatch/tasks#1187 AC10: a daily count of failed widget runs by widget, without searching logs.
  @unit
  Scenario: Telemetry: a dashboard widget's failed runs are counted by stock widget and outcome
    Given a dashboard widget built from a stock catalogue widget
    When its LangWatchQL run is refused or fails
    Then lwql_dashboard_widget_failures_total counts it with template set to the stock widget's id and outcome set to the error code
    And its labels are template and outcome only
    And the card's dashboardId and widgetId stay on its "LangWatchQL failed" line, for drill-down

  @unit
  Scenario: Telemetry: a widget not built from a stock widget counts its failures as custom
    Given a dashboard widget with no templateId, or a templateId the catalogue does not know
    When its LangWatchQL run fails
    Then lwql_dashboard_widget_failures_total counts it with template "custom"
    And no text the browser sent becomes a label value unless it is a stock widget's id

  @unit
  Scenario: Telemetry: a cancelled widget run, or another caller's failure, is no widget failure
    When a dashboard widget's run is cancelled because the reader left
    And a run from the workbench, the REST API, Langy or any other caller fails
    Then lwql_dashboard_widget_failures_total does not count it
    And lwql_queries_total still counts it under its caller and outcome

  @unit
  Scenario: Telemetry: each stock widget's memory-limit failure series starts at 0
    Given a process that has run no LangWatchQL query yet
    When its query telemetry starts
    Then lwql_dashboard_widget_failures_total has a query_memory_exceeded series at 0 for every stock widget and for custom
    And it writes no other widget-failure series

  @unit
  Scenario: Telemetry: the server's stock widget ids match the catalogue
    Given the copy of the stock widget ids the analytics server labels widget failures by
    Then it equals the catalogue's widgets that have code, in catalogue order

  # Owner: the ClickHouse memory alert subtracts LangWatchQL's own memory refusals on the shared
  # server only; a private server's never reach its count (langwatch/tasks#1439).
  @unit
  Scenario: Telemetry: a query is counted by the ClickHouse it ran on
    When a LangWatchQL query is answered, refused or fails
    Then lwql_queries_total labels it target "private" when its route chose an organisation's own ClickHouse
    And target "shared" when its route chose the shared ClickHouse, or it was refused before a route was chosen
    And a query over its memory limit on an organisation's own ClickHouse is counted under "private", never "shared"
    And target takes no other value, never an organisation or project id

  @integration
  Scenario: Telemetry: a From LangWatch board's widgets count as dashboard widgets
    Given a member opens a From LangWatch board
    When its widgets run their queries
    Then each run sends the board as "curated/<template id>", the widget's key as its widgetId and as its templateId
    And the server counts it under the caller "dashboard_widget"
    And only the widget editor's preview and the workbench count as "workbench"

  @unit
  Scenario: Telemetry: the caller is set by the server from the door the query came in by
    Given a query from a dashboard widget, the workbench, the REST API or a saved chart
    Then its caller is "dashboard_widget", "workbench", "rest_api" or "saved_chart"
    And the browser never names the caller itself

  @integration
  Scenario: Telemetry: a key's query is counted by the client that sent it
    Given an API key runs a LangWatchQL query
    When the request names the LangWatch CLI, a local or hosted MCP server, or any other client
    Then its caller is "cli", "mcp" or "rest_api"
    And an unknown client is counted as "rest_api", so the label keeps a fixed set of values

  @unit
  Scenario: Telemetry: a query Langy runs with its session key counts as langy
    Given Langy runs a LangWatchQL query with the session key it was given for a chat
    When the request comes from the CLI, an MCP server or any other client
    Then its caller is "langy"
