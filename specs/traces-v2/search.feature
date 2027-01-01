# Search & Filter System — Gherkin Spec
# Covers: search bar, query syntax, autocomplete, filter sidebar, facets, range sliders,
#         two-way sync, time range selector, error states, performance, facet density

# ─────────────────────────────────────────────────────────────────────────────
# TIME RANGE SELECTOR
# ─────────────────────────────────────────────────────────────────────────────

Feature: Search and filter system

Rule: Time range selector
  The time range picker sits in the toolbar strip and controls the date window for queries.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces spanning the last 30 days

  Scenario: Default time range is last 30 days
    When the Observe page loads
    Then the time range selector displays "30d"
    And the trace table shows only traces from the last 30 days

  Scenario: Selecting a preset time range
    When the user opens the time range selector
    Then rolling presets are available for "Last 15 minutes", "Last 1 hour", "Last 4 hours", "Last 24 hours", "Last 7 days", "Last 30 days", and "Last 60 days"
    And period-to-date presets are available for "This week", "This month", and "This quarter"

  Scenario: Applying a preset filters traces to that range
    When the user selects "Last 7 days"
    Then the trace table shows traces from the last 7 days
    And the time range selector label updates to "7d"

  Scenario: Absolute range entered in the picker
    When the user opens the time range selector
    Then the popover shows an "Absolute range" panel with From and To datetime-local fields alongside the preset list
    When the user enters absolute From/To values and clicks Apply
    Then the trace table shows traces within that absolute range

  Scenario: Time range preset is reflected in the URL fragment
    When the user selects "Last 1 hour"
    Then the URL fragment encodes the active lens id and "preset=1h"

  Scenario: Absolute custom range is reflected in URL fragment
    When the user sets an absolute range via the From/To fields
    Then the URL fragment encodes the absolute from/to timestamps

  Scenario: Time range is restored from the URL fragment on page load
    Given the user previously selected "Last 7 days" (encoded into the URL fragment)
    When the user reloads or navigates back to the Observe page
    Then the time range selector displays "7d"

  # The trigger sits inside the toolbar strip alongside Spans, Model,
  # Group-by, etc. — earlier it was rendered with `size="sm"` while all
  # siblings were `size="xs"`, which made it visibly taller and broke
  # the strip's horizontal rhythm. Match the sibling size; the verbose
  # label keeps its weight via paddingX.
  Scenario: Time range trigger height matches other toolbar items
    When the Observe page loads
    Then the time range trigger renders at the same height as the surrounding toolbar buttons


# ─────────────────────────────────────────────────────────────────────────────
# SEARCH BAR LAYOUT AND BEHAVIOR
# ─────────────────────────────────────────────────────────────────────────────

Rule: Search bar layout and behavior
  A single input field spanning the full width below the nav bar for query input.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  @integration
  Scenario: Search bar renders with placeholder text
    When the Observe page loads
    Then the search bar spans the full width below the nav bar
    And the placeholder text reads "Search filters or type what you are looking for"
    And the placeholder is the same whether or not Langy is available

  Scenario: Search bar shows the current active query
    Given the search bar contains "@status:error AND @model:gpt-4o"
    Then the search bar displays "@status:error AND @model:gpt-4o" as the active query

  Scenario: Clear all button resets the search bar and filters
    Given the search bar contains "@status:error"
    When the user clicks the "Clear all" button
    Then the search bar is empty
    And all filter sidebar controls are reset to neutral

  @integration
  Scenario: Pressing Enter applies the query
    When the user types "@status:error" in the search bar
    And presses Enter
    Then the trace table filters to show only error traces
    And no request went out before Enter

  Scenario: The inline hint names Enter
    Given the search bar is focused with text in it
    Then the hint after the text reads "⏎ Enter to search"
    And no other key submits the search

  @unit
  Scenario: The inline hint shows only while typed text is unsubmitted
    Given the user typed "foo bar baz" in the search bar
    When the user presses Enter and the bar shows the resulting chip
    Then the "⏎ Enter to search" hint is gone
    And it comes back only once the user types text that was not searched

  @integration
  Scenario: Typing does not trigger live search
    When the user types "@status:err" without pressing Enter
    Then the trace table does not update
    And the filter store does not change
    And only autocomplete suggestions and chip highlighting update live


  # Pasting a multi-line error message used to create one Paragraph node
  # per line, growing the editor vertically until it pushed the rest of
  # the page below the viewport (the editor's `whiteSpace: nowrap` only
  # affected inline wrap, not paragraph stacking). Paste now flattens
  # newlines/tabs into spaces and caps the inserted text at 2000 chars.
  # A CSS `max-height` on the editor is the defense-in-depth in case
  # another path bypasses the sanitizer.

  Scenario: Pasting a multi-line string collapses newlines into spaces
    Given the search bar is empty and focused
    When the user pastes a multi-line error stack trace
    Then the inserted content has no newlines or tabs
    And the search bar height does not exceed its `max-height` cap

  Scenario: Pasting an extremely long single line is capped
    Given the search bar is empty and focused
    When the user pastes 10 KB of unbroken text
    Then only the first 2000 characters are inserted
    And the bar layout remains intact (no overlap with the page header)

  Scenario: Pasted content with no whitespace scrolls horizontally
    Given the search bar contains a 1500-char unbreakable token
    Then the editor scrolls horizontally within its bounds
    And the rest of the page is not pushed off-screen


# ─────────────────────────────────────────────────────────────────────────────
# SEARCH BAR KEYBOARD SHORTCUTS
# ─────────────────────────────────────────────────────────────────────────────

Rule: Search bar keyboard shortcuts
  Keyboard shortcuts for efficient search interaction.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Slash key focuses the search bar
    Given the search bar is not focused
    When the user presses "/"
    Then the search bar receives focus

  Scenario: Escape clears focus from the search bar
    Given the search bar is focused
    When the user presses Escape
    Then the search bar loses focus
    And focus returns to the trace table

  Scenario: Up and Down arrows navigate autocomplete suggestions
    Given the search bar is focused
    And autocomplete suggestions are visible
    When the user presses the Down arrow
    Then the next autocomplete suggestion is highlighted

  Scenario: Tab accepts the current autocomplete suggestion
    Given the search bar is focused
    And an autocomplete suggestion is highlighted
    When the user presses Tab
    Then the highlighted suggestion is inserted into the search bar

  # The search bar used to carry a lightbulb button whose popover listed
  # these tips. That was one more button crowding the bar; the tips now live
  # in the single keyboard-shortcuts dialog (opened with "?") alongside every
  # other shortcut, so there is one place to look.
  Scenario: Search tips live in the keyboard shortcuts dialog
    Given the search bar is shown
    Then there is no lightbulb "Search shortcuts" button next to it
    When the user opens the keyboard shortcuts dialog with "?"
    Then a "Search" section lists: Ask AI to build a query (⌘/Ctrl I),
      combine a facet with OR (Shift or ⌘/Ctrl click), and flip an operator
      by clicking AND / OR in the query


# ─────────────────────────────────────────────────────────────────────────────
# QUERY SYNTAX
# ─────────────────────────────────────────────────────────────────────────────

Rule: Query syntax
  The query language supports field expressions, free text, boolean operators, and grouping.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Exact field match
    When the user searches for "@status:error"
    Then only traces with status "error" are shown

  Scenario: Prefix match with glob
    When the user searches for "@model:gpt*"
    Then traces with models matching "gpt" prefix are shown

  Scenario: Free text search in quotes
    When the user searches for "refund policy"
    Then traces with "refund policy" in their input or output content are shown
    And traces whose trace name or any span name contains "refund policy" are shown

  Scenario: Negation with NOT
    When the user searches for "NOT @status:error"
    Then traces with status "error" are excluded from results

  @unit
  Scenario: NOT over a bracketed group negates the whole group
    Given traces that are errors on "gpt-4o-mini", errors on another model, and not errors on "gpt-4o-mini"
    When the user searches for "NOT (@status:error AND @model:gpt-4o-mini)"
    Then only the errors on "gpt-4o-mini" are excluded
    And "NOT (@status:error OR @model:gpt-4o-mini)" excludes every error and every "gpt-4o-mini" trace
    And a NOT inside the group cancels only on its own term while the AND still becomes an OR, so "NOT (NOT @status:error AND @model:gpt-4o-mini)" keeps every error and every trace not on "gpt-4o-mini"
    And the trace list and an automation's match on a single trace give the same answer

  @unit
  Scenario: NOT over an evaluator group keeps the evaluator's own results together
    Given a trace where evaluator "x" scored 0.3 and evaluator "y" scored 0.9
    When the user searches for "NOT (@evaluator:x AND @evaluatorScore:>0.5)"
    Then the trace is shown, because x did not score above 0.5
    And the compiled query passes the tenant guard instead of erroring
    And the evaluator stays tied to its results only when they are written in one AND chain; a written-out form such as "NOT (NOT @evaluator:x OR NOT @evaluatorScore:>0.5)" reads them separately

  @integration
  Scenario: The table lists exactly the complement of a group under NOT
    Given stored traces that are errors on a model, errors on another model, and not errors on that model
    When the trace list reads "NOT (@status:error AND @model:<model>)" and "NOT (@status:error OR @model:<model>)"
    Then each lists the traces its group leaves out, no more and no fewer
    And the table total and the sidebar's counts agree with that list

  Scenario: CSV shorthand for OR within a field
    When the user searches for "@status:error,warning"
    Then traces with status "error" or "warning" are shown

  Scenario: AND operator combines conditions
    When the user searches for "@status:error AND @model:gpt-4o"
    Then only traces with status "error" AND model "gpt-4o" are shown

  Scenario: OR operator matches either condition
    When the user searches for "@status:error OR @model:gpt-4o"
    Then traces with status "error" OR model "gpt-4o" are shown

  Scenario: One level of grouping with parentheses
    When the user searches for "(@status:error OR @status:warning) AND @model:gpt-4o"
    Then traces matching error or warning status AND gpt-4o model are shown

  Scenario: Nested parentheses are rejected
    When the user searches for "((A OR B) AND C) OR D"
    Then the search bar shows an invalid query error

  Scenario: Range syntax with greater-than
    When the user searches for "@cost:>0.01"
    Then only traces with cost greater than 0.01 are shown

  Scenario: Range syntax with less-than
    When the user searches for "@duration:<500"
    Then only traces with duration less than 500ms are shown

  Scenario: Range syntax with bracketed interval
    When the user searches for "@cost:[0.01 TO 1.00]"
    Then only traces with cost between 0.01 and 1.00 are shown

  # Negation shorthand: liqe accepts "-field:value" in addition to "NOT field:value"
  Scenario: Hyphen prefix is shorthand for NOT
    When the user searches for "-@status:error"
    Then traces with status "error" are excluded from results

  Scenario: Unquoted free text is treated as full-text search
    When the user types "timeout" without quotes or @ prefix
    Then it is treated as a full-text search across trace content


# ─────────────────────────────────────────────────────────────────────────────
# FREE TEXT REACHES SPAN NAMES
# ─────────────────────────────────────────────────────────────────────────────

# Free text used to match only ComputedInput and ComputedOutput, so a trace
# whose span name was the only place the query appeared was invisible to the
# search box. Searching "codex" returned nothing even though Codex traces
# existed, because the tool name lives on the span, not in the captured I/O.
# Span names are now part of the same free-text clause: the trace's own name
# (the root span's name, held on trace_summaries) plus every span name in
# stored_spans, matched as a case-insensitive substring the way the I/O
# columns already are.
Rule: Free text matches span names as well as captured I/O
  When a query is answered from stored data, a free-text term is looked for in
  the trace input, the trace output, the trace name, and the names of the
  trace's spans. Any one of them matching surfaces the trace. The in-memory
  evaluator that automation dispatch uses is narrower, and the last scenario
  in this rule pins how.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: A term that appears only in a span name still finds the trace
    Given a trace has a span named "codex" and no occurrence of "codex" in its input or output
    When the user searches for "codex"
    Then that trace is in the results

  Scenario: A term that appears only in the trace name still finds the trace
    Given a trace is named "codex exec" and no occurrence of "codex" in its input or output
    When the user searches for "codex"
    Then that trace is in the results

  Scenario: Span name matching is case-insensitive substring matching
    Given a trace has a span named "Codex.Exec"
    When the user searches for "codex"
    Then that trace is in the results

  Scenario: A term in no field at all does not match
    Given a trace has no occurrence of "codex" in its input, output, trace name, or any span name
    When the user searches for "codex"
    Then that trace is not in the results

  Scenario: Negated free text excludes a span-name match
    Given a trace has a span named "codex"
    When the user searches for "NOT codex"
    Then that trace is not in the results

  # Both free-text paths carry the same promise: the traces-v2 search bar
  # (which is also what Langy searches through) and the legacy messages list
  # and public search endpoint.
  Scenario: The legacy messages list search also reaches span names
    Given a trace has a span named "codex" and no occurrence of "codex" in its input or output
    When the same term is searched through the legacy messages list search
    Then that trace is in the results

  # Ranking is deliberately unchanged. Neither free-text path scores results:
  # they are boolean SQL filters and the list stays ordered newest-first, so
  # "prioritising" a span-name match means including it in the match set at
  # all rather than assigning it a relevance weight.
  Scenario: Results stay in chronological order
    Given several traces match "codex" by span name and by input content
    When the user searches for "codex"
    Then the results are ordered newest first, not by which field matched

  # The one place the two sides of the query language do not agree. A trigger's
  # filter is re-checked in memory at dispatch time against the settled fold
  # state, which carries the trace name but no span rows. Treating the missing
  # spans as unknown and failing the tag closed would stop every negated
  # free-text trigger from matching, so the narrower answer is the deliberate
  # choice: it can miss a match that only a span name would have made. A
  # dispatcher that starts deriving spans becomes exact with no change needed.
  @unit
  Scenario: A trigger's in-memory re-check cannot see span names
    Given an automation whose filter is the free text "codex"
    And a trace whose only occurrence of "codex" is a span name
    When the filter is re-checked in memory at dispatch time, with no span rows loaded
    Then the trace does not match
    But the same filter run against stored data does surface that trace

  @unit
  Scenario: The in-memory re-check still matches on the trace name
    Given an automation whose filter is the free text "codex"
    And a trace named "codex exec" with no occurrence of "codex" in its input or output
    When the filter is re-checked in memory at dispatch time
    Then the trace matches, because the trace name travels with the fold state


# ─────────────────────────────────────────────────────────────────────────────
# SUPPORTED SEARCH FIELDS
# ─────────────────────────────────────────────────────────────────────────────

Rule: Supported search fields
  The query language supports specific fields for filtering traces.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with varied attributes

  Scenario: Filter by origin
    When the user searches for "@origin:application"
    Then only traces with origin "application" are shown

  Scenario: Filter by status
    When the user searches for "@status:error"
    Then only traces with error status are shown

  Scenario: Filter by model with partial match
    When the user searches for "@model:claude*"
    Then traces with models matching "claude" prefix are shown

  Scenario: Filter by service
    When the user searches for "@service:finance"
    Then only traces from the "finance" service are shown

  Scenario: Filter by span type
    When the user searches for "@spanType:agent"
    Then only traces containing agent spans are shown

  Scenario: Filter by user ID
    When the user searches for "@user:abc123"
    Then only traces from user "abc123" are shown

  Scenario: Filter by conversation ID
    When the user searches for "@conversation:thread_xyz"
    Then only traces belonging to that conversation thread are shown

  Scenario: Filter by token count
    When the user searches for "@tokens:>1000"
    Then only traces with more than 1000 tokens are shown

  Scenario: Existence check with @has
    When the user searches for "@has:annotation"
    Then only traces that have an annotation attached are shown

  # @has and @none accept the closed enum: error, eval, feedback, annotation,
  # conversation, user, customer, topic, subtopic, label
  Scenario: Negative existence check with @none
    When the user searches for "@none:user"
    Then only traces without a user identifier are shown

  Scenario: Filter by event name
    When the user searches for "@event:user.feedback"
    Then only traces with a "user.feedback" event are shown

  Scenario: Filter by eval name
    When the user searches for "@eval:faithfulness"
    Then only traces with a "faithfulness" evaluation are shown

  Scenario: Filter by trace ID
    When the user searches for "@traceId:a3f8c2d1"
    Then only the trace with that exact ID is shown


# ─────────────────────────────────────────────────────────────────────────────
# AUTOCOMPLETE
# ─────────────────────────────────────────────────────────────────────────────

Rule: Search bar autocomplete
  Autocomplete assists users with field names and known values.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Focusing the empty search bar shows all field names
    When the user focuses the empty search bar
    Then the dropdown opens in field mode listing every known field grouped by Trace / Span / Event / Eval / Metrics / Scenario

  Scenario: Typing a partial field name filters the dropdown
    When the user types "mo" in the search bar
    Then the dropdown shows "model" as a matching field

  Scenario: Typing field: shows known values for that field
    When the user types "model:" in the search bar
    Then the dropdown opens in value mode for "model"
    And it lists known model values from the discover payload (facet topValues)

  # Static enum values come from FIELD_VALUES in metadata.ts
  Scenario: Closed enum fields autocomplete from static values
    When the user types "status:" in the search bar
    Then the dropdown lists "error", "warning", and "ok"


# ─────────────────────────────────────────────────────────────────────────────
# FILTER COLUMN LAYOUT
# ─────────────────────────────────────────────────────────────────────────────

Rule: Filter column layout
  A scrollable sidebar with categorical facets and range sliders.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with varied attributes

  # Round 3 flattened the sidebar — there are no longer Trace /
  # Subjects / Span / Evaluators / Metrics / Prompts headings between
  # sections. The grouping has moved to the FacetManagerPopover and
  # has been rebuilt around AI-observability axes:
  #   Origin → Model → Cost → Errors → Quality → Events → Subjects
  #   → Topics → Custom
  # Drag-reorder operates section-by-section in the flat sidebar; the
  # popover's groups are fixed for now (their order may become
  # operator-customisable in a follow-up).

  Scenario: Filter sidebar renders facets as a flat, drag-reorderable list
    When the Observe page loads (and the user has expanded the sidebar)
    Then the filter sidebar shows facet sections in a flat list (no Trace / Subjects / Span / Evaluators headings)
    And the operator can drag any section's grip handle to reorder its position in the list

  Scenario: FacetManagerPopover groups facets by AI-observability axis
    When the user opens the manage-facets popover from the sidebar header
    Then the picker shows groups in this order: Origin, Model, Cost, Errors, Quality, Events, Subjects, Topics, Custom
    And the Quality group lists evaluator, evaluator status, verdict, score, and annotation together
    And the Cost group lists cost, the token family, and the latency family together

  Scenario: Dynamic facets appear only when data exists
    Given traces include user IDs
    Then the User facet section appears in the sidebar (under the Subjects group when viewed from the popover)
    Given no traces have label data
    Then the Label facet section is not rendered

  Scenario: Facet sections are collapsible
    When the user clicks a facet section heading
    Then the section collapses, showing only the heading

  Scenario: Auto-expand small sections
    Given a section has at most AUTO_EXPAND_THRESHOLD (5) values
    Then the section is auto-expanded when first rendered


# ─────────────────────────────────────────────────────────────────────────────
# FILTER COLUMN COLLAPSE AND EXPAND
# ─────────────────────────────────────────────────────────────────────────────

Rule: Filter column collapse and expand
  The entire filter sidebar can be collapsed to a narrow strip.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Sidebar starts collapsed by default
    When the Observe page loads for the first time
    Then the sidebar is collapsed (default `sidebarCollapsed=true` in `uiStore`)
    And it renders as a narrow icon rail

  Scenario: Collapsed sidebar shows facet icons grouped by section
    Given the sidebar is collapsed
    Then each facet section is represented by its lucide icon (from FACET_ICONS), not a letter abbreviation
    And clusters are visually separated by SectionGroup

  Scenario: Expanding the collapsed sidebar with the chevron
    Given the sidebar is collapsed
    When the user clicks the "Expand sidebar" chevron icon button
    Then the sidebar expands to its full width

  Scenario: Expanding by clicking a section icon
    Given the sidebar is collapsed
    When the user clicks any facet icon
    Then the sidebar expands to its full width

  Scenario: Keyboard shortcut toggles sidebar collapse
    Given the search bar (and any other text input) is not focused
    When the user presses "["
    Then `useUIStore.toggleSidebar` fires and the sidebar collapse state toggles

  Scenario: Active filter badge in collapsed state
    Given the sidebar is collapsed
    And the user has any include or exclude filter active on Status
    Then the Status icon shows an active-count badge

  Scenario: Collapsed state is persisted in localStorage
    Given the user collapses or expands the sidebar
    When the user navigates away and returns to the Observe page
    Then the sidebar restores from `langwatch:traces-v2:ui` in localStorage


# ─────────────────────────────────────────────────────────────────────────────
# CATEGORICAL FACETS — THREE-STAGE CHECKBOXES
# ─────────────────────────────────────────────────────────────────────────────

Rule: Categorical facet three-stage checkboxes
  Each facet value has a three-state checkbox cycling through neutral, include, and exclude.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with error, warning, and ok statuses

  Scenario: Checkbox starts in neutral state
    When the Observe page loads
    Then all facet checkboxes are in neutral state (unchecked, muted text)

  Scenario: First click sets include state
    When the user clicks the "Error" row under Status
    Then `filterStore.toggleFacet("status","error")` runs
    And the search bar text gains a "status:error" clause
    And the trace table filters to show only error traces

  Scenario: Second click sets exclude state
    Given the "Error" row is in include state
    When the user clicks it again
    Then the clause becomes "NOT status:error"
    And the trace table filters to show all traces except errors

  Scenario: Third click returns to neutral state
    Given the "Error" row is in exclude state
    When the user clicks it again
    Then the "status:error" clause is removed from the query

  Scenario: Include whitelist mode filters to matching traces only
    When the user includes "Error" and "Warning" under Status
    Then only error and warning traces are shown

  Scenario: Exclude blacklist mode hides matching traces
    When the user excludes "Error" under Status (with no includes)
    Then all traces except errors are shown

  Scenario: Include and exclude combined applies include first then subtracts
    When the user includes "Error" and "Warning" and excludes "OK" under Status
    Then the include filter applies first, then the exclude subtracts from results

  Scenario: Entire row is clickable
    When the user clicks the label text or count area of a facet row
    Then the checkbox state cycles the same as clicking the checkbox directly


# ─────────────────────────────────────────────────────────────────────────────
# FILTER ITEM ROW LAYOUT
# ─────────────────────────────────────────────────────────────────────────────

Rule: Filter item row layout
  Every filter item follows a consistent layout: checkbox, optional color dot, label, count.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Status facet rows show color dots
    Then each Status value (Error, Warning, OK) shows a color dot (red, yellow, green)

  Scenario: Origin facet rows show color dots
    Then each Origin value shows a color dot (blue, purple, orange)

  Scenario: Service and Model facets use mono font
    Then Service and Model facet labels are rendered in mono font

  Scenario: Origin and Status facets use standard font
    Then Origin, Status, and Span Type facet labels are rendered in standard font

  Scenario: Counts are right-aligned in mono font
    Then all facet counts are right-aligned and rendered in mono font with muted color

  Scenario: Long labels are truncated with ellipsis
    Given a facet value with a very long label
    Then the label is displayed on a single line with text-overflow ellipsis


# ─────────────────────────────────────────────────────────────────────────────
# CATEGORICAL FACET SELECTION LOGIC
# ─────────────────────────────────────────────────────────────────────────────

Rule: Categorical facet selection logic
  Selections within a facet are OR; selections across facets are AND.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with varied statuses and models

  Scenario: Multiple selections within a facet produce OR
    When the user checks "Error" and "Warning" under Status
    Then the query contains "(@status:error OR @status:warning)"
    And traces with either status are shown

  Scenario: Selections across facets produce AND
    When the user checks "Error" under Status and "gpt-4o" under Model
    Then the query contains "@status:error AND @model:gpt-4o"
    And only traces matching both conditions are shown

  Scenario: Combined within and across facet selections
    When the user checks "Error" and "Warning" under Status and "gpt-4o" under Model
    Then the query is "(@status:error OR @status:warning) AND @model:gpt-4o"

  @unit
  Scenario: A value a group in the search bar makes optional is marked as in group
    When the user searches for "NOT (@status:error AND @model:gpt-5-mini)" or "@status:error OR @model:gpt-5-mini"
    Then the "Error" row under Status and the "gpt-5-mini" row under Model are neither included nor excluded
    And each says "in group", titled "Part of a group in the search bar" and then what a click does
    And clicking such a row does what it did before

  @unit
  Scenario: Values every result must match keep their include or exclude mark
    When the user searches for "@status:error AND @model:gpt-5-mini", "NOT (@status:error OR @model:gpt-5-mini)" or "@status:error OR @status:warning"
    Then each named row shows include or exclude as before, with no "in group" label

  @unit
  Scenario: The exclude button on a row in a group says what a click does
    When the user searches for "NOT (@status:error AND @model:gpt-5-mini)" and hovers the "Error" row
    Then its exclude button reads "Remove Error from the group" and is not pressed, because a click removes "Error" from that group, which can widen or narrow what it hides
    And the same holds for "NOT (@evaluator:abc AND @evaluatorVerdict:fail)" and the "gpt-5-mini" row of "@status:error AND NOT (@status:error AND @model:gpt-5-mini)"
    And on a row in a group the query names plainly, as in "@status:error OR @model:gpt-5-mini", the button reads "Exclude <value>", because a click excludes it from every result

  @unit
  Scenario: Attribute, metadata and event rows a group makes optional also say in group
    When a group in the search bar makes an attribute, metadata or event value optional, as "NOT (@status:error AND @attribute.metadata.customer:acme)" does for the "acme" row under Metadata
    Then its row in the sidebar says "in group" and is neither included nor excluded
    And its title and accessible name say what a click does: "remove from the group" for a negated term, "exclude" for a plain one
    And clicking it does what it did before


# ─────────────────────────────────────────────────────────────────────────────
# RANGE FACETS
# ─────────────────────────────────────────────────────────────────────────────

Rule: Range facets
  Double-handled sliders for Tokens, Cost, and Latency filtering.
  # Numeric facets can also be shown as Discrete value pickers — see
  # specs/traces-v2/numeric-facet-modes.feature (Range is this slider).

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with varied token counts, costs, and latencies

  Scenario: Tokens slider adjusts token range filter
    When the user adjusts the Tokens slider to 500..5000
    Then the query contains "tokens:[500 TO 5000]"
    And only traces within that token range are shown

  Scenario: Cost slider adjusts cost range filter
    When the user adjusts the Cost slider to 0.01..1.00
    Then the query contains "cost:[0.01 TO 1.00]"
    And only traces within that cost range are shown

  Scenario: Latency slider adjusts duration range filter
    When the user adjusts the Duration slider to 1000..10000
    Then the query contains "duration:[1000 TO 10000]"
    And only traces within that duration range are shown

  Scenario: Slider min and max are derived from actual data
    Given the maximum observed cost is $2.50
    Then the Cost slider range is $0 to $2.50

  Scenario: Range facet is hidden when no data exists
    Given no traces have cost data
    Then the Cost slider is not rendered

  Scenario: Search bar updates live during slider drag
    When the user drags the Cost slider handle
    Then the search bar text updates live to reflect the current range value
    But no query is executed until the user releases the handle

  Scenario: Query fires 300ms after slider release
    When the user releases the Cost slider handle
    Then the query executes after a 300ms debounce

  Scenario: Re-grabbing slider within debounce window cancels pending query
    When the user releases the Cost slider handle
    And grabs the slider again within 300ms
    Then the pending query is cancelled


# ─────────────────────────────────────────────────────────────────────────────
# ORIGIN-SPECIFIC FACETS
# ─────────────────────────────────────────────────────────────────────────────

# Not yet implemented as of 2026-05-01 — no origin-aware facet expansion logic
# in FilterSidebar; scenario/eval facets are always visible from the registry.
@planned
Rule: Origin-specific facets
  Additional facets appear when a specific origin is selected.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces from application, simulation, and evaluation origins

  Scenario: Simulation origin adds scenario and verdict facets
    When the user selects "Simulation" under Origin
    Then a "Scenario" facet appears with scenario names
    And a "Verdict" facet appears with Pass and Fail options

  Scenario: Evaluation origin adds eval type and score range facets
    When the user selects "Evaluation" under Origin
    Then an "Eval Type" facet appears with evaluation type names
    And a "Score Range" slider appears

  Scenario: Application origin shows only standard facets
    When the user selects "Application" under Origin
    Then no additional origin-specific facets appear


# ─────────────────────────────────────────────────────────────────────────────
# LENS-LOCKED FILTERS
# ─────────────────────────────────────────────────────────────────────────────

# Not yet implemented as of 2026-05-01 — lenses store filterText only, no
# lock semantics; the sidebar always renders fully editable controls.
@planned
Rule: Lens-locked filters
  Presets can lock facet values, preventing user modification.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the user is viewing the Errors lens

  Scenario: Locked facet section is collapsed and non-expandable
    Then the Status facet section is collapsed
    And the heading shows a lock icon with "Status: error (set by Errors)"
    And clicking the heading does not expand the section

  Scenario: Locked checkbox disables negation
    Then the Error checkbox is locked to include-only
    And clicking the checkbox does not cycle to exclude or neutral

  Scenario: Locked facet tooltip explains the lock
    When the user hovers over the locked Status heading
    Then a tooltip reads "This filter is set by the Errors view. Switch to All Traces to change it."


# ─────────────────────────────────────────────────────────────────────────────
# TWO-WAY SYNC — CHECKBOX TO SEARCH BAR
# ─────────────────────────────────────────────────────────────────────────────

Rule: Two-way sync from sidebar to search bar
  Checking a checkbox updates the AST and serializes to the search bar.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Checking a checkbox adds a clause to the search bar
    When the user checks "Error" under Status
    Then the search bar shows "@status:error"

  Scenario: Checking multiple values in one facet produces OR
    When the user checks "Error" and "Warning" under Status
    Then the search bar shows "(@status:error OR @status:warning)"

  # A second value of the SAME field must OR, not AND — a trace's field
  # can't equal two values at once, so AND-ing them matches nothing. This
  # happens automatically on a plain click (no modifier key).
  @unit
  Scenario: A second same-field value OR-combines on a plain click
    Given the search bar contains "@origin:sample"
    When the user checks "Application" under Origin
    Then the search bar shows "(@origin:sample OR @origin:application)"

  # Operator precedence guard: liqe binds "A AND b OR c" as "(A AND b) OR c",
  # so a same-field OR mixed into an AND query must stay parenthesised or it
  # silently widens the whole query.
  @unit
  Scenario: A same-field OR alongside another facet stays parenthesised
    Given the search bar contains "@model:gpt-4o AND @origin:sample"
    When the user checks "Application" under Origin
    Then the search bar shows "@model:gpt-4o AND (@origin:sample OR @origin:application)"

  # A cross-FIELD pick still AND-combines (the narrowing default).
  @unit
  Scenario: A value in a different facet AND-combines
    Given the search bar contains "@origin:sample"
    When the user checks "Error" under Status
    Then the search bar shows "@origin:sample AND @status:error"

  # Removing a value from a same-field OR group unwraps cleanly: a
  # two-value group collapses to a bare clause with no stray parens.
  @unit
  Scenario: Unchecking down to one value collapses the OR group to a bare clause
    Given the search bar contains "(@origin:sample OR @origin:application)"
    When the user unchecks "Application" under Origin
    Then the search bar shows "@origin:sample"

  Scenario: Unchecking the last checkbox removes the clause
    Given the user has "Error" checked under Status
    When the user unchecks "Error"
    Then the "@status:error" clause is removed from the search bar


# ─────────────────────────────────────────────────────────────────────────────
# INCLUDE / EXCLUDE ROW AFFORDANCE
# ─────────────────────────────────────────────────────────────────────────────

# Each facet value row carries an explicit two-zone affordance so users
# don't have to learn the hidden "click again to exclude" cycle. The row
# body includes the value; a trailing minus button (revealed on hover, but
# always shown once a value is active) excludes it. This makes the NOT
# action discoverable without a tooltip and removes the click-twice guess.
Rule: Facet value rows expose include and exclude directly
  A value can be included (row body) or excluded (trailing minus) in one
  deliberate click each, rather than cycling through hidden states.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Clicking a neutral value's row body includes it
    Given "Error" under Status is neutral
    When the user clicks the "Error" row body
    Then the search bar shows "@status:error"

  @integration
  Scenario: Clicking the exclude affordance on a value excludes it
    Given "Error" under Status is neutral
    When the user clicks the exclude affordance on "Error"
    Then the search bar shows "NOT @status:error"

  @integration
  Scenario: Clicking the exclude affordance on an included value flips it to excluded
    Given "Error" under Status is included
    When the user clicks the exclude affordance on "Error"
    Then the search bar shows "NOT @status:error"

  @integration
  Scenario: Clicking the row body of an excluded value clears it back to neutral
    Given "Error" under Status is excluded
    When the user clicks the "Error" row body
    Then the "@status:error" clause is removed from the search bar


# ─────────────────────────────────────────────────────────────────────────────
# SAME-FIELD "ANY OF" HEADER HINT
# ─────────────────────────────────────────────────────────────────────────────

# When two or more values of the same field are included, they combine with
# OR (a trace's field can only equal one value at a time). The section header
# surfaces a quiet "any of" hint so it's obvious the included values are
# alternatives, not a narrowing AND — without forcing the user to read the
# query bar.
Rule: Same-field multi-select shows an "any of" header hint
  A section with 2+ included values labels them as alternatives.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  @integration
  Scenario: Two included values in one section show the any-of hint
    Given "Error" and "Warning" under Status are both included
    Then the Status section header shows an "any of" hint

  @integration
  Scenario: A single included value shows no any-of hint
    Given only "Error" under Status is included
    Then the Status section header shows no "any of" hint

  Scenario: Moving a slider updates the search bar
    When the user adjusts the Cost slider to 0.01..1.00
    Then the search bar shows "cost:[0.01 TO 1.00]"

  Scenario: Sidebar changes preserve existing free text clauses
    Given the search bar contains "\"refund\""
    When the user checks "Error" under Status
    Then the search bar shows "\"refund\" AND @status:error"


# ─────────────────────────────────────────────────────────────────────────────
# TWO-WAY SYNC — SEARCH BAR TO SIDEBAR
# ─────────────────────────────────────────────────────────────────────────────

Rule: Two-way sync from search bar to sidebar
  Typing a query updates the AST and projects onto sidebar controls.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Typing a field clause checks the corresponding checkbox
    When the user types "@status:error" and presses Enter
    Then the Error checkbox under Status is set to include state

  Scenario: Typing a CSV clause checks multiple checkboxes
    When the user types "@status:error,warning" and presses Enter
    Then the Error and Warning checkboxes under Status are set to include state

  Scenario: Typing a NOT clause sets exclude state on the checkbox
    When the user types "NOT @status:error" and presses Enter
    Then the Error checkbox under Status is set to exclude state (red indeterminate)

  Scenario: Typing a range clause positions the slider
    When the user types "cost:[0.01 TO 1.00]" and presses Enter
    Then the Cost slider is positioned at 0.01 to 1.00

  Scenario: Deleting a clause from the search bar unchecks the corresponding checkbox
    Given the search bar contains "@status:error AND @model:gpt-4o"
    When the user removes "@model:gpt-4o" and presses Enter
    Then the gpt-4o checkbox under Model returns to neutral state

  Scenario: Fields with no sidebar equivalent are silently skipped
    When the user types "@user:abc123 AND @status:error" and presses Enter
    Then the Error checkbox is set to include state
    And the sidebar shows no control for the @user clause


# ─────────────────────────────────────────────────────────────────────────────
# TWO-WAY SYNC — ROUND-TRIP FIDELITY
# ─────────────────────────────────────────────────────────────────────────────

Rule: Two-way sync round-trip fidelity
  The parse-AST-serialize cycle produces the same query string.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Simple query round-trips exactly
    When the user types "@status:error AND @model:gpt-4o" and presses Enter
    Then the search bar text reads "@status:error AND @model:gpt-4o"

  Scenario: Whitespace is normalized in round-trip
    When the user types "@status:error   AND   @model:gpt-4o" and presses Enter
    Then the search bar text reads "@status:error AND @model:gpt-4o"

  Scenario: Field order is preserved
    When the user types "@model:gpt-4o AND @status:error" and presses Enter
    Then the search bar text reads "@model:gpt-4o AND @status:error"

  Scenario: CSV values are sorted alphabetically
    When the user types "@status:warning,error" and presses Enter
    Then the search bar text reads "@status:error,warning"


# ─────────────────────────────────────────────────────────────────────────────
# TWO-WAY SYNC — EDGE CASES
# ─────────────────────────────────────────────────────────────────────────────

Rule: Two-way sync edge cases
  Handling of invalid queries, cross-facet OR, and rapid interactions.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Invalid query syntax does not update the sidebar
    Given the sidebar shows no active filters
    When the user types "@status:" (incomplete query)
    Then the search bar shows a red outline and an error message
    And the sidebar retains its current state from the last valid query

  Scenario: Fixing an invalid query syncs the sidebar
    Given the search bar has an invalid query with a red outline
    When the user fixes the syntax and presses Enter
    Then the sidebar syncs to the new valid state

  # Cross-field OR is built and edited entirely in the filter bar, where
  # the query breakdown renders the full AND/OR/paren grouping. It is NOT
  # created by clicking facet rows, and the sidebar shows no warning badge
  # and no cross-section linking decoration (no OR pills, coloured rails,
  # or connector lines). The sidebar still reflects same-field OR — active
  # values are highlighted in their section.
  Scenario: Cross-field OR is typed in the filter bar, not linked in the sidebar
    When the user types "@status:error OR @model:gpt-4o" and presses Enter
    Then the filter bar shows the OR grouping in its query breakdown
    And the sidebar shows no warning badge
    And the sidebar shows no cross-section OR linking decoration

  Scenario: Parenthesized OR within one facet maps to multi-select
    When the user types "@status:error AND (@model:gpt-4o OR @model:claude*)" and presses Enter
    Then gpt-4o and claude* are both checked under Model

  Scenario: Free text has no sidebar representation
    When the user types "\"refund\"" and presses Enter
    Then the search bar shows "\"refund\""
    And no sidebar checkbox or control reflects the free text

  Scenario: Sidebar interactions preserve non-sidebar clauses
    Given the search bar contains "@user:abc123 AND \"refund\""
    When the user checks "Error" under Status
    Then the search bar shows "@user:abc123 AND \"refund\" AND @status:error"

  Scenario: Rapid checkbox clicks debounce query execution
    When the user clicks three checkboxes in quick succession
    Then each checkbox state updates immediately in the UI
    And only one query fires after the last click

  Scenario: Optimistic UI reverts on query failure
    Given the user clicks a checkbox
    And the query execution fails
    Then the checkbox reverts to its pre-click state with a brief shake animation


# ─────────────────────────────────────────────────────────────────────────────
# FACET COUNT UPDATES
# ─────────────────────────────────────────────────────────────────────────────

Rule: Facet count updates
  Facet counts reflect the currently filtered dataset: the active query, the
  exact time window the table reads, and the same hidden origins. Each facet
  is counted with its own field left out of the query, so it keeps listing
  its other values and each value's count is what the table would show with
  that value selected.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  @integration
  Scenario: Facet counts update when a filter is applied
    When the user checks "Error" under Status
    Then the count badges on all other facets update to reflect the filtered dataset

  @integration
  Scenario: Facet counts show how many results another filter would yield
    Given the user has "Error" checked under Status
    Then the Model facet counts show how many error traces each model has
    And the Status facet still lists "Ok" with its own count, because the facet's own field is left out

  # A rolling "to" is the instant the request was built, and the table read
  # drops it for that reason. A facet read on another table has to agree.
  @unit
  Scenario: A live window leaves the facet membership uncapped
    Given the window is a rolling preset
    When a facet on another table is counted under the active filter
    Then the membership test carries no upper bound on the window
    And an absolute window still carries both bounds

  @unit
  Scenario: Facet counts are fetched in a single batched query
    When the user applies a filter
    Then all facet counts are fetched in one query, not one per facet

  @integration
  Scenario: A facet value's count equals the table count after selecting it
    Given the user has "Error" checked under Status
    And the Service facet shows "api" with a count
    When the user checks "api" under Service
    Then the table's total is that count

  @integration
  Scenario: Facets show nothing under a query the table answers with zero traces
    Given the user applied a query that matches no trace
    Then the table shows no traces
    And no facet the query does not name shows a nonzero count

  @unit
  Scenario: A facet on spans or evaluations reads the listed traces once any filter is active
    Given the query names only an evaluator facet
    Then that facet counts the evaluations of the traces in the window, its own field left out
    And Langy's own traces and traces outside the window are not counted

  @unit
  Scenario: Span and evaluation facets count the whole window while no filter is active
    Given no query is active
    Then the span and evaluation facets count every row in the window
    And they are counted again through the listed traces as soon as a filter is applied

  # The sidebar's numbers come from the same predicate the table runs, so the
  # read is never served from the shared discover cache while a query is on.
  @unit
  @integration
  Scenario: Facet counts are cached only per query and window
    When the user changes the query or the time window
    Then the counts are requested again for the new input
    And a count kept for a previous input is never shown as the current one

  # One tenant's slow facet scan must not hold the statement slots every other
  # tenant's reads queue for.
  @unit
  Scenario: A capped facet read gives its shared slot back
    When a sidebar facet read runs past its time or memory cap
    Then the server stops that scan and the sidebar omits that facet
    And a facet that sets its own memory ceiling keeps it, with the time cap added

  @unit
  Scenario: A repeated facet request shares the count still running
    Given the facet counts for a query, window and viewer are still running
    When the same request arrives again
    Then it is answered by the running count, not a second scan
    And a request differing in query, eval runs or protections runs its own count
    And a repeat after the count has answered counts afresh

  # A live window's bounds roll forward on every request, so a repeat that
  # differs only by that roll asks for the same counts.
  @unit
  Scenario: A live repeat in the same minute shares the count still running
    Given the facet counts for a live window are still running
    When the page asks again with its bounds rolled forward within the same minute
    Then it is answered by the running count, not a second scan

  @unit
  Scenario: A facet read stopped at its time cap is not run again
    When a sidebar facet read is stopped at its time cap
    Then the client answers with the timeout instead of running the read again

  @unit
  Scenario: One facet discovery pass runs per tenant window at a time
    Given a discovery pass for a tenant's window is still running in a process
    When more viewers open the sidebar, or the live window rolls to its next bucket
    Then that process starts no second pass for that window
    And the pass runs a bounded number of ClickHouse statements at once
    And a pass that failed is not started again until a short cooldown passes

  # The `discover_updated` push is the fast path; a viewer answered pending
  # must not depend on it arriving.
  @unit
  Scenario: A viewer answered pending asks again until the facets land
    Given the sidebar's last discover answer was pending
    Then it asks again every few seconds
    And it stops asking once the facets have landed or a read fails

  Scenario: Facet counts leave out the hidden origin and the traces outside the window
    Given the project has a trace from Langy's own origin in the window
    And a trace outside the selected window
    Then neither trace is counted in any facet but Origin
    And the Origin facet still offers Langy with its count
    And the counts read the window the table reads, never a rounded one

# ─────────────────────────────────────────────────────────────────────────────
# NUMBERS THAT AGREE
# ─────────────────────────────────────────────────────────────────────────────

Rule: Numbers that agree
  Every count on the Explorer reads the total the list already returned for
  the active filter and window, so no two surfaces can disagree.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  # The selection header, the pagination line and the sidebar total all render
  # from one selector, so the two scenarios below are the whole rule: the
  # selector answers one total, and the surfaces print what it answers.
  @integration
  Scenario: One selector answers the total, the noun and the page ids
    Given the list read answered a total for the active filter
    Then the selector answers that total, the noun for the lens and the ids on the page
    And on the Conversations lens it answers the sessions read's total, named in conversations

  @integration
  Scenario: The pagination line and the sidebar total show one number
    Given the list read answered a total for the active filter
    Then the pagination line and the sidebar total both show that number
    And on the Conversations lens the number is the sessions read's total, named in conversations

  @integration
  Scenario: A total of one is named in the singular
    Given the list read answered a total of one for the active filter
    Then the pagination line and the sidebar total both read "1 trace"
    And on the Conversations lens they both read "1 conversation"

  @integration
  Scenario: Counts next to values are hidden until the filtered counts land
    Given the sidebar renders from the previous session's facet shape
    And the filtered counts for the active query have not arrived
    Then each facet value shows its name and no count
    When the filtered counts arrive
    Then each facet value shows its count for the active query


# ─────────────────────────────────────────────────────────────────────────────
# FACET COUNT DISPLAY AND APPROXIMATION
# ─────────────────────────────────────────────────────────────────────────────

# Not yet implemented as of 2026-05-01 — sidebar shows raw integer counts;
# no approximate-count "~" formatting, no >10K threshold, no tooltip.
@planned
Rule: Facet count display and approximation
  Counts are exact for small result sets and approximate for large ones.

  Background:
    Given the user is authenticated with "traces:view" permission

  Scenario: Exact counts below 10,000 traces
    Given the filtered result set has fewer than 10,000 traces
    Then facet counts display the exact number (e.g., "45", "1,230")

  Scenario: Approximate counts above 10,000 traces
    Given the filtered result set exceeds 10,000 traces
    Then facet counts display with a "~" prefix (e.g., "~12.3K")

  Scenario: Count formatting with K suffix
    Given a facet value has 1,200 matching traces
    Then the count displays as "1.2K"

  Scenario: Count formatting with M suffix
    Given a facet value has 1,200,000 matching traces
    Then the count displays as "1.2M"


# ─────────────────────────────────────────────────────────────────────────────
# ZERO-COUNT VALUES AFTER FILTERING
# ─────────────────────────────────────────────────────────────────────────────

Rule: Zero-count values after filtering
  Facet values with zero matches are hidden unless actively selected.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Zero-count values are hidden
    Given the user filters by "@model:gpt-4o"
    And no traces match status "Warning" with model "gpt-4o"
    Then the "Warning" option disappears from the Status facet

  Scenario: Actively checked zero-count values remain visible
    Given the user has "Warning" checked under Status
    When the user applies another filter that reduces Warning count to zero
    Then "Warning" stays visible with count "0" and remains checked

  Scenario: Hidden values reappear when filters are cleared
    Given some Status values are hidden due to active filters
    When the user clears all filters
    Then all Status values reappear with updated counts


# ─────────────────────────────────────────────────────────────────────────────
# HIGH-CARDINALITY FACETS (5+ VALUES)
# ─────────────────────────────────────────────────────────────────────────────

Rule: High-cardinality facets
  Facets with 5 or more values show their top 5 values with expand and search capabilities.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has 18 distinct model values

  Scenario: Top 5 values shown by default sorted by count descending
    Then the Model facet shows the top 5 values sorted by count descending

  Scenario: Show more expander reveals remaining values
    Then a "Show 13 more" expander appears below the top 5 values
    When the user clicks "Show 13 more"
    Then the remaining 13 values are revealed sorted by count descending
    And the expander text changes to "Show less"

  Scenario: Collapse after expanding
    Given the user expanded the Model facet
    When the user clicks "Show less"
    Then only the top 5 values are visible again

  Scenario: Search input appears for facets with 5+ values
    Given a facet has at least SEARCHABLE_VALUE_THRESHOLD (5) values
    Then an inline filter input appears in the section

  Scenario: Typing in facet search filters the value list
    When the user types "gpt" in the Model facet search
    Then only model values containing "gpt" are displayed

  Scenario: Expanded state persists for the session
    Given the user expanded the Model facet
    When the user scrolls away and back
    Then the Model facet remains expanded

  Scenario: Expanded state resets on page reload
    Given the user expanded the Model facet
    When the user reloads the page
    Then the Model facet shows only the top 5 values


# ─────────────────────────────────────────────────────────────────────────────
# VERY HIGH-CARDINALITY FACETS (50+ VALUES)
# ─────────────────────────────────────────────────────────────────────────────

Rule: Very high-cardinality facets
  Facets with 50 or more values cap visible items and rely on search.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has 60 distinct service values

  Scenario: Show more expander is capped at 30 total
    Then the Service facet shows the top 5 values
    And a "Show 25 more" expander appears
    When the user clicks "Show 25 more"
    Then 30 total values are visible
    And a message reads "And 30 more — use search to filter"

  @integration
  Scenario: Facet search matches against all values
    When the user types "finance" in the Service facet search
    Then values matching "finance" from all 60 services are shown inline
    And they supplement the preloaded top-5 rather than replacing it

  @integration
  Scenario: Editing a search-bar value chip searches all values, not just the preloaded set
    Given the user has a "service:" filter chip in the search bar
    When the user clicks the chip and edits the value to a prefix
    Then the matching preloaded values and any matching values beyond the preloaded set both appear in the picker
    And they supplement the preloaded set rather than replacing it

  Scenario: Clearing facet search returns to top-5 view
    Given the user is searching in the Service facet
    When the user clears the search input
    Then the top 5 values are displayed again

  Scenario: SpanName is a sidebar facet under Span
    Then a "Span Name" facet section appears in the Span group
    And it surfaces the most-frequent span names with counts


# ─────────────────────────────────────────────────────────────────────────────
# DATA GATING
# ─────────────────────────────────────────────────────────────────────────────

Rule: Data gating
  Facet values are populated from actual data, not hardcoded.

  Background:
    Given the user is authenticated with "traces:view" permission

  Scenario: Facet values come from actual data
    Given the project has traces from services "finance" and "support"
    Then the Service facet shows "finance" and "support"
    And no other service values appear

  Scenario: Single-value facets are still shown
    Given all traces come from the service "finance"
    Then the Service facet shows "finance" as the only value

  Scenario: Range slider bounds match actual data
    Given the maximum observed latency is 45 seconds
    Then the Latency slider range is 0s to 45s


# ─────────────────────────────────────────────────────────────────────────────
# ERROR STATES
# ─────────────────────────────────────────────────────────────────────────────

Rule: Error states
  Graceful handling of query errors, timeouts, and data failures.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Malformed query syntax shows inline error
    When the user types a query with unmatched quotes
    Then the search bar shows a red outline
    And an inline message below reads "Invalid query syntax — check for unmatched quotes or parentheses."
    And no query is executed

  Scenario: ClickHouse query timeout shows retry option
    Given a query takes too long to execute
    Then the trace table shows "Query timed out. Try narrowing your filters or reducing the time range."
    And a "Retry" button is available

  Scenario: Facet count load failure shows stale counts
    Given facet counts fail to load
    Then the previously loaded counts remain visible
    And a subtle "outdated" badge appears on the affected facet section header
    And hovering the badge shows a tooltip: "Counts may be outdated. Click to refresh."

  Scenario: Clicking outdated badge retries facet count load
    Given the "outdated" badge is showing on a facet section
    When the user clicks the badge
    Then the facet counts are re-fetched


# ─────────────────────────────────────────────────────────────────────────────
# PERFORMANCE
# ─────────────────────────────────────────────────────────────────────────────

Rule: Performance
  Debouncing, batching, and approximation keep the UI responsive.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Checkbox clicks are debounced before query execution
    When the user clicks a checkbox
    Then the query executes after a 300ms debounce period

  Scenario: Multiple rapid clicks produce a single query
    When the user clicks three checkboxes within 300ms
    Then only one query is fired after the final click

  Scenario: Search bar waits for Enter to execute
    When the user types in the search bar without pressing Enter
    Then no query is executed
    And only autocomplete suggestions update

  Scenario: Slider drag does not fire queries
    When the user drags a slider handle
    Then no query is executed until the handle is released


# ─────────────────────────────────────────────────────────────────────────────
# ENTER ROUTES A SENTENCE
# ─────────────────────────────────────────────────────────────────────────────

Rule: Enter routes a sentence
  Enter is the only way a typed text leaves the search bar. A text made of
  `field:value` terms is applied as typed, with no request. A text with bare
  words is a sentence, and `tracesV2.routeSearch` decides what it is: a
  filter the query language can express, a judgement each trace needs (an
  Instant Eval), a literal phrase, or a question for Langy. The classifier
  makes the call in one category question over the sentence and a line of
  context (lens, window, the filter fields, the evaluators and events the
  project has); a deployment without the classifier asks the FAST model to
  decide and build in one call; a deployment with neither searches the
  phrase and says why. Routing is counted on a metric and never metered.
  A failure on the way degrades, it is not an error state in the bar: a
  filter that cannot be written becomes the phrase, and a judge question
  that cannot be written becomes a judgement of the sentence as typed. The
  strip under the bar says which, and offers the model settings when a
  model is what was missing.
  See dev/docs/adr/139-trace-search-routes-on-enter.md.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  @unit
  Scenario: A sentence about what the agent did is offered to the classifier as a judgement
    When the classifier's routing question is built
    Then the instant_eval option names judging what the agent did, such as a tool called with a wrong value or tests not re-run
    And the free_text option says a description of something that happened is not a literal string

  @integration
  Scenario: Enter on a sentence asks the router
    Given the search bar contains the applied query "model:gpt-4o"
    When the user types "annoyed users" and presses Enter
    Then `tracesV2.routeSearch` is called with the text, the visible time range, the applied query and the active lens
    And nothing changes on screen until it answers
    And a second Enter before the answer supersedes it

  @unit
  Scenario: A sentence the filter language can express becomes chips
    Given the classifier answers "filter" for "errors from gpt-4 service:checkout"
    When the router runs
    Then the FAST model builds the filter for "errors from gpt-4" with the live field catalogue
    And the result is merged with the explicit term: "service:checkout AND status:error"
    And the bar shows the query as chips
    And a strip under the bar reads "Searched as: <query>" with "Search the words instead"
    And "Search the words instead" applies the sentence as one quoted phrase

  @integration
  Scenario: The routed query replaces the sentence in the bar while the bar keeps focus
    Given the user typed "annoyed users" and pressed Enter
    And the bar still has focus
    When the query the router produced is applied
    Then the bar shows the applied query as chips, with the caret at its end
    And a bar the user kept typing in after Enter keeps what they typed
    And the Enter hint sits after the applied query, not where the sentence ended

  @unit
  Scenario: Explicit terms typed next to a sentence are kept
    When the user types "annoyed users status:error asking refunds"
    Then the sentence is "annoyed users asking refunds"
    And the explicit query is "status:error"
    And a quoted phrase or a negated word counts as explicit, not as part of the sentence

  # The two halves are rejoined with AND, so a word the writer put under an OR
  # would come back meaning something else than they typed.
  @unit
  Scenario: A word under an OR stays in the explicit query
    When the user types "status:error OR refund"
    Then the sentence is empty
    And the explicit query is "status:error OR refund"
    And the query is applied as typed rather than routed

  @unit
  Scenario: An apostrophe inside a word is part of the word, not a quote
    When the user types "where did a member ask about cover their plan doesn't include?"
    Then the whole text is the sentence and nothing is a syntax error
    And contractions, possessives and a trailing plural possessive stay words too
    And a value in single quotes is still a quoted value

  # Evaluator types and model names carry a slash (langevals/llm_boolean,
  # openai/gpt-5). A value opened with a slash is still a regex.
  @unit
  Scenario: A slash inside an unquoted value is part of the value
    When the user types "evaluator:langevals/llm_boolean AND evaluatorVerdict:fail"
    Then the query parses with "langevals/llm_boolean" as one value
    And "traceName:/check/" is still a regex

  # A quoted value still missing its closing quote does not parse, so its chip
  # is drawn without the parser. An open quote reads as it will once closed:
  # everything after it is the value.
  @unit
  Scenario: A quoted value still being typed is drawn as one chip
    When the user has typed `errorMessage:"rate limit exc` and not closed the quote
    Then one chip covers the field, the quote and every word typed after it
    And it is one chip after every character typed on the way there, a space included
    And the U+00A0 the editor writes for a space is part of the chip like a space
    And an escaped quote inside the value does not close it
    And a value opened with a single quote is drawn the same way

  @unit
  Scenario: An apostrophe inside an open quoted value stays in the chip
    When the user has typed `errorMessage:"the model didn't answ` and not closed the quote
    Then one chip covers the text up to the last character typed

  @unit
  Scenario: A term after a closed quote is its own chip while its quote is open
    When the user has typed `errorMessage:"rate limit" model:"gpt 5` and not closed the second quote
    Then the closed term is one chip and the open term is a second chip
    And an operator word inside the open value is not drawn as an operator

  @integration
  Scenario: The editor draws an open quoted value as one chip wherever the caret sits
    Given the search bar editor holds `errorMessage:"rate limit exceeded` with the quote not closed
    When the caret is moved back between two words of the value
    Then the editor shows one chip holding the whole text

  @unit
  Scenario: A lowercase "not" inside a sentence is a word of the sentence
    When the user types "where did a member ask about cover that is not in their plan?"
    Then the whole text, "not" included, is the sentence
    And an uppercase NOT is still the negation operator

  @unit
  Scenario: The editor uppercases an operator only where it joins filter terms
    When the user types "not" after a bare word of a sentence
    Then it stays lowercase
    And "and", "or" and "not" typed after a field:value term, a quoted phrase or a group are uppercased
    And "not" typed at the start, after an opening parenthesis or after an operator is uppercased

  @unit
  Scenario: Joining a query that holds a top-level OR groups it first
    Given a query "(a) OR (b)" and an addition "c"
    Then the joined query reads "((a) OR (b)) AND c"
    And a query already wrapped in one pair of parentheses is not wrapped again

  # A rejected key makes the provider's own response body the credential, so
  # the log line gets the same curation the customer-facing disclosure gets.
  @unit
  Scenario: A provider failure is logged curated, never raw
    Given a provider call fails with its own message
    When the failure is logged
    Then the line carries the provider, the model and the status code
    And none of the provider's own text is in it

  @unit
  Scenario: A filter the model could not write becomes a phrase search
    Given the classifier answers "filter"
    And the FAST model answers an empty query
    When the router runs
    Then the sentence is searched as one quoted phrase
    And the result says it fell back from the filter route

  @unit
  Scenario: A sentence that needs a judgement becomes an Instant Eval question
    Given the classifier answers "instant_eval" for "annoyed users status:error" on the Conversations lens
    When the router runs
    Then the FAST model rewrites the sentence into a judge question with a yes and a no criterion
    And the target is "threads" on the Conversations lens and "traces" on every other lens
    And the result carries the explicit terms as `otherQuery` and the phrase search as `fallbackQuery`

  # A sentence classified as a judgement describes a judgement whether or not
  # a model is there to sharpen it. Matching the words literally instead is a
  # different search that answers a question nobody asked.
  @unit
  Scenario: A judge question no model could write is judged as typed
    Given the classifier answers "instant_eval" for "frustrated users status:error"
    And the FAST model fails to write the judge question
    When the router runs
    Then the result is an Instant Eval whose question is "frustrated users"
    And it carries no criteria, the way a chip typed by hand does
    And it says the model failed, with the handled code it failed with
    And the strip under the bar reads both
    And the log line names the cause: the handled code, the model and the status

  @unit
  Scenario: A project with no model still judges the sentence
    Given the classifier answers "instant_eval" for "frustrated users"
    And the project has no FAST model configured
    When the router runs
    Then the result is an Instant Eval whose question is "frustrated users"
    And it says no model is connected, which the strip under the bar reads

  # One line, because the question is already on screen twice: in the chip
  # and in the progress bar over the table.
  @integration
  Scenario: A search that ran without a model says so
    Given a judgement ran on the sentence as typed
    Then a strip under the bar reads "Interpreted as an Instant Eval. The search model failed (ai_query_provider_error), so your words are judged as typed."
    And it names no code when the failure carried none
    And it reads "No model is connected for search" when that is the problem instead
    And it carries a "Configure models" button to the model provider settings
    And a phrase search another route fell back to gets the same strip, reading "Interpreted as a phrase. No model is connected for search, so your words are matched as typed."

  @integration
  Scenario: A refused key says so, and where to look
    Given the search model's provider refused the key, with a 401 or 403, or a 400 saying the key is invalid
    And the sentence was searched as a phrase
    Then the strip says the sentence was not read as a question
    And it points at the default model's key in Settings > Model providers
    And it shows neither the key nor the provider's own message

  @integration
  Scenario: A question that was read as an Instant Eval never says it was not read
    Given the search model's provider refused the key
    And the sentence was judged as typed as an Instant Eval
    Then the strip points at the key and does not say the sentence was not read as a question

  @integration
  Scenario: A server error or rate limit does not blame the key
    Given the search model's provider failed with any other error
    Then the strip says the search model failed and to try again
    And it does not mention the key

  @unit
  Scenario: The router tells a refused key from other provider failures
    Given a provider error with status 401, 403, or 400 saying API_KEY_INVALID
    When the router falls back
    Then the model trouble is "key_refused"
    And any other status leaves it "model_failed"

  @integration
  Scenario: The way to fix it can be dismissed
    Given the strip under the bar is showing its "Configure models" button
    When the reader dismisses it
    Then the button goes and the line saying what the search was read as stays
    And it stays dismissed for that project on later searches

  @unit
  Scenario: An existing evaluator answers the judgement as a filter
    Given the classifier answers "instant_eval" for "hallucinated answers"
    And the project has results from the evaluator "ragas/faithfulness"
    When the FAST model prefers the evaluator
    Then the result is the filter "evaluator:ragas/faithfulness AND evaluatorVerdict:fail"
    And it carries the reason the evaluator was chosen

  @integration
  Scenario: An Instant Eval route starts a run
    Given the router answered "instant_eval"
    When the Explorer receives the payload through `useInstantEvalRoute`
    Then an `eval:"<question>"` chip is applied and a run starts under the cost rule
    # The cost rule, the progress bar and the refusals are specified in
    # specs/traces-v2/instant-eval-search.feature.

  @unit
  Scenario: A literal phrase is searched as one phrase
    Given the classifier answers "free_text" for "cannot connect to database service:api"
    When the router runs
    Then the query is `service:api AND "cannot connect to database"`
    And no model is called

  # A question is never a literal string to look for: nobody types "Was the
  # customer frustrated?" hoping a trace contains those words.
  @unit
  Scenario: A question the classifier or the model calls a phrase is judged instead
    Given Instant Evals are available for the project
    And the classifier, or the model without one, answers "free_text" for "Was the customer frustrated?"
    When the router runs
    Then the result is an Instant Eval on that question, rewritten by the FAST model like any judgement
    And a sentence that is not a question, such as "cannot connect to database", is still searched as one phrase

  @unit
  Scenario: A question no model could route is judged as typed
    Given Instant Evals are available for the project
    And no classifier answered and the FAST model fails or is not configured
    When the user submits "Was the customer frustrated?"
    Then the result is an Instant Eval whose question is "Was the customer frustrated?"
    And it says the model failed, as a judgement without a model does

  @unit
  Scenario: A question stays a phrase search while Instant Evals are unavailable
    Given Instant Evals are not available for the project
    And the classifier answers "free_text" for "Was the customer frustrated?"
    When the router runs
    Then the sentence is searched as one quoted phrase

  @unit
  Scenario: A sentence reads as a question when it asks one
    Then "Was the customer frustrated?" and "did the agent call the refund tool" read as questions
    And "cannot connect to database", "how", "is" and "?" do not

  @unit
  Scenario: A question for the assistant goes to Langy with the view attached
    Given the classifier answers "langy" for "why did errors spike this morning"
    When the router runs
    Then the whole typed text is handed to Langy as the question
    And the view and the applied search are attached, as the Ask Langy button attaches them
    And the option is not offered to the classifier when Langy is not available to the user

  @unit
  Scenario: Without the classifier the model decides and builds in one call
    Given the deployment has no classifier configured
    When the user submits "failing calls model:gpt-4o"
    Then the FAST model answers a route and, for a filter, the query in the same call
    And a filter answer is merged with the explicit terms: "model:gpt-4o AND (status:error OR status:warning)"

  @unit
  Scenario: Without a classifier or a model the words are searched as a phrase
    Given the deployment has no classifier configured
    And the project has no FAST model configured
    When the user submits "annoyed users"
    Then the query `"annoyed users"` is applied
    And the result says no model is connected
    And the strip under the bar says the words were read as one phrase
    And it links to the model provider settings in a new tab

  @integration
  Scenario: Back returns to the search before
    Given the user submitted "status:error" and then "model:gpt-5-mini"
    When the user presses the browser's Back button
    Then the Explorer stays open on "status:error", with its window, lens and run keys
    And Forward returns to "model:gpt-5-mini"
    # A submitted search (Enter, a facet click, a range or lens pick, a Langy
    # action) is a history entry. Restoring one is not a new search.

  @integration
  Scenario: Run progress and run keys never add history entries
    Given a search whose Instant Eval run is registered a moment after the submit
    When the run key reaches the URL
    Then it is written into the entry the submit made

  @unit
  Scenario: With Instant Evals not released for the project the router does not offer the judgement route
    Given Instant Evals are not released for the project
    When the user submits "annoyed users"
    Then the classifier is asked without the instant_eval option
    And the model is told the instant_eval route is not available
    And a judgement answer from either is searched as a filter or as the phrase
    And no Instant Eval popover or dialog is shown

  @integration
  Scenario: A model whose provider is disabled counts as no model
    Given the deployment has no classifier configured
    And the project's FAST model belongs to a provider that is disabled
    When the user submits "annoyed users"
    Then the query `"annoyed users"` is applied
    And the result says no model is connected

  @unit
  Scenario: A classified route that finds the provider disabled says a model is unavailable
    Given the classifier answers "filter"
    And the project's FAST model belongs to a provider that is disabled
    When the user submits "failing calls"
    Then the query `"failing calls"` is applied
    And the result says no model is connected

  @unit
  Scenario: A model failure is a phrase search, not an error
    Given the FAST model fails on every attempt
    When the user submits "annoyed users"
    Then the query `"annoyed users"` is applied
    And no error banner is shown
    And the result says the model failed rather than that none is connected

  @integration
  Scenario: A router call that fails says the words were searched instead
    Given `tracesV2.routeSearch` cannot be reached
    When the user submits "annoyed users"
    Then the words are applied as a quoted phrase
    And a warning toast carries the registry's words for the failure
    And it adds "The words were searched as a phrase instead."

  @unit
  Scenario: The client refuses a sentence past the term ceiling before sending it
    Given the user applies eleven bare words as a filter
    Then the client's validation refuses it with "Too many separate terms. Put the sentence in quotes to search it as one phrase."
    And ten bare words pass
    And the same eleven words in quotes pass as one node
    # Eleven bare words are twenty-one nodes: the translator's ceiling is twenty.

  @unit
  Scenario: The server refuses a sentence past the term ceiling with its own code
    Given a filter with more than twenty nodes reaches the server
    Then it is refused with the code `filter_too_complex`, a 422 and customer fault
    And `meta.maxNodes` carries the ceiling
    And the customer copy reads "Too many separate terms" and "Put the sentence in quotes to search it as one phrase."

  @integration
  Scenario: A sentence past the term ceiling offers to search it as one phrase
    Given the table failed with `filter_too_complex`
    Then the error state offers "Search it as one phrase"
    And clicking it applies the query with its bare words as one quoted phrase and the explicit terms kept

  @unit
  Scenario: The fix quotes the sentence as one phrase
    Given the query "status:error one two three four five six seven eight nine ten eleven"
    When it is requoted
    Then it reads `status:error AND "one two three four five six seven eight nine ten eleven"`
    And a query with no bare words is returned untouched


# ─────────────────────────────────────────────────────────────────────────────
# AI QUERY COMPOSER
# ─────────────────────────────────────────────────────────────────────────────

Rule: The search bar's ask affordance belongs to Langy when Langy is available
  The Ask AI query composer predates Langy. For a user who has Langy (it is
  rolled out to them and they may start a conversation), the search bar's ask
  button is the Langy entry point instead: a Langy-styled ask surface floats
  over the search bar — at the top of the trace explorer, next to the traces
  the question is about — and Enter hands the question and the active search
  to the Langy panel. When the panel is already open there is no second
  composer: the panel takes the question. Users without Langy keep the inline
  Ask AI composer below, unchanged — the affordance is never a dead button.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces
    And Langy is available to the user, with permission to start a conversation

  @integration
  Scenario: The ask button reads Ask Langy
    When the Observe page loads
    Then the search bar's ask button reads "Ask Langy"
    And the placeholder and the inline hint are the same as without Langy
    # The button is the way to Langy; typed text goes to the search router
    # on Enter (see "Enter routes a sentence").

  Scenario: Clicking Ask Langy floats the ask surface over the search bar
    Given the Langy panel is closed
    When the user clicks "Ask Langy"
    Then a Langy-styled ask surface floats where the search bar was
    And the user can type their question there, next to their traces
    And the inline AI composer does not open

  @integration
  Scenario: With Langy available the ⌘I shortcut belongs to the Langy panel
    Given the Langy panel is closed
    When the user presses ⌘I / Ctrl+I on the Observe page
    Then the search bar does not answer the shortcut, and no floating surface opens
    # ⌘I toggles the Langy panel on every page of the product. Two listeners
    # on one key opened the surface and the panel together, and the panel
    # opening retired the surface, so the key keeps its one product-wide
    # meaning. The panel reads the view and the search as page context.

  @integration
  Scenario: Without Langy the ⌘I shortcut opens the Ask AI bar
    Given Langy is not available to the user
    When the user presses ⌘I / Ctrl+I on the Observe page
    Then the structured bar is replaced by the floating Ask AI bar

  Scenario: The floating surface shows what will go with the question
    Given the search bar contains the applied query "status:error"
    When the user opens the Langy ask surface
    Then it says the active search goes with the question

  # Regression: the trace host's ask once handed the question to nothing, so the
  # surface dissolved and no panel opened.
  @integration @regression
  Scenario: Enter hands the question and the search to the panel
    Given the Langy ask surface is open with "why are these failing?" typed
    And the search bar contains the applied query "status:error"
    When the user presses Enter
    Then the ask surface dissolves
    And the Langy panel opens and asks "why are these failing?"
    And the active search rides along as attached context

  @unit
  @integration
  Scenario: Ask Langy sends the whole view with the question
    Given the search bar contains the applied query "status:error"
    And the Conversations lens is active over the last 7 days
    When the user asks "why are these failing?" through Ask Langy
    Then the view is attached first: data source, time range, lens, grouping, sort and the search
    And the search is attached second as the filter the agent applies
    # The explicit route sends at least what the passive page context sends.

  Scenario: Escape closes the ask surface without sending anything
    Given the Langy ask surface is open
    When the user presses Escape
    Then the surface closes and the search bar returns
    And nothing was sent or attached

  Scenario: An open Langy panel is used instead of a second composer
    Given the Langy panel is already open
    And the search bar contains the applied query "status:error"
    When the user clicks "Ask Langy"
    Then no floating surface appears
    And the active search attaches to the open panel's conversation context

  Scenario: The panel opening elsewhere retires the floating surface
    Given the Langy ask surface is open
    When the Langy panel opens some other way
    Then the ask surface closes — two composers are never on screen

  @integration
  Scenario: Cmd+Enter is plain Enter
    Given the user typed "why are checkout traces failing" in the search bar
    When the user presses Cmd+Enter or Ctrl+Enter
    Then the text is submitted the way plain Enter submits it
    And the search router decides where it goes
    # There is one path out of the bar. A sentence that is a question for
    # the assistant reaches Langy through the router's `langy` route.

  @unit
  Scenario: A question that is just the applied filter is not attached twice
    Given the search bar contains the applied query "status:error"
    When Langy is asked "status:error" through the handoff
    Then no separate search attachment duplicates it

  Scenario: No model provider setup is demanded on the way to Langy
    Given the project has no enabled model provider
    When the user clicks "Ask Langy"
    Then the Langy ask surface opens
    # Langy walks the user through model setup itself when it needs one.

  Scenario: Sample data keeps the handoff gated
    Given the trace list is showing sample data
    Then the ask button is dimmed
    And its tooltip explains it works on real traces, not the sample data

  Scenario: A broken ask surface gives the search bar straight back
    Given the Langy ask surface fails to render
    Then the surface folds away and the search bar returns
    And searching keeps working

  Scenario: The keyboard shortcuts dialog names Langy
    When the user opens the keyboard shortcuts dialog with "?"
    Then the "Search" section lists "Ask Langy about these traces" for ⌘/Ctrl I

  Scenario: Without Langy the inline Ask AI composer remains
    Given Langy is not available to the user
    Then the search bar's ask button reads "Ask AI"
    And clicking it opens the inline AI composer

Rule: AI query composer (Ask AI)
  Natural-language → query translation runs in a separate FloatingAiBar mode,
  not inline in the structured search bar. This is the ask affordance for
  users WITHOUT Langy (see the rule above).

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces
    And Langy is not available to the user

  Scenario: Free text in the structured bar goes through the router on Enter
    When the user types "show me all errors" in the structured search bar
    And presses Enter
    Then the search router decides what it is (see "Enter routes a sentence")
    And the inline composer is not opened

  Scenario: Ask AI button enters AI mode
    When the user clicks "Ask AI" (or presses ⌘I / Ctrl+I)
    Then the structured bar is replaced by a FloatingAiBar
    And submitting a prompt calls `tracesV2.aiAction` (or `tracesV2.aiQuery`)

  Scenario: Ask AI is gated on a configured model provider
    Given the project has no enabled model provider
    When the user clicks the Ask AI button
    Then a primer popover points the user at /settings/model-providers
    And AI mode is not entered

  # The system prompts that drive `generateTraceQueryFromPrompt` and
  # `generateTraceAction` were rewritten in Round 3 with explicit
  # prompt-engineering structure: clear identity, action-kind decision
  # tree, field-discipline guardrail, no-time-clauses rule, anti-
  # patterns, and few-shot examples covering the common shapes (single
  # field, multi-field AND, value-side OR, NOT, ranges, free text, save
  # phrasing, ambiguous → empty). The contract surface is unchanged —
  # these scenarios pin behaviour the new prompt is supposed to enforce.

  Rule: AI translation honours the field catalog
    The model never invents fields that aren't in the dynamic catalog
    sent in the system prompt, and never injects time clauses (those
    are owned by the time-range selector outside the query).

    Background:
      Given the user is authenticated with "traces:view" permission
      And the project has traces

    Scenario: Unknown attribute is dropped, not invented
      When the user asks "show me traces with `vendor_tier:gold`"
      And `vendor_tier` is not in the field catalog
      Then the AI returns a query that does NOT contain `vendor_tier`
      And the AI either omits the concept or returns an empty query

    Scenario: Time clauses are not emitted
      When the user asks "errors in the last hour"
      Then the AI returns `status:error` (or equivalent)
      And the query contains no time-related field (no `timestamp`, no `occurredAt`, etc.)

    Scenario: Save phrasing routes to create_lens
      When the user asks "save this view as Failing GPT-4"
      Then the AI returns kind `create_lens`
      And the lens name is "Failing GPT-4" in Title Case
      And the query is the filter implied by the request

    Scenario: Filter phrasing routes to apply_query
      When the user asks "show errors"
      Then the AI returns kind `apply_query`
      And the query is the filter implied by the request

    Scenario: Vague request returns an empty query
      When the user asks "the good ones"
      Then the AI returns kind `apply_query` with an empty query string
      And the caller treats it as a no-op (the operator sees a gentle "couldn't translate" hint, not a hallucinated filter)

  # The composer previously surfaced one of two static strings ("AI
  # couldn't generate a query…" / "AI's reply didn't match the trace
  # query syntax…") regardless of what actually failed. Both hid the
  # provider/model/HTTP context the operator needed to act on. The
  # backend now curates the provider exception into a typed
  # `AiActionError` with `code`, a polished `message`, and a `details`
  # block. The composer renders `message` as the inline pill; clicking
  # the pill opens a popover with the structured fields. Stack traces
  # never cross the wire.

  Scenario: Provider error surfaces a curated headline and details
    Given the AI search request fails with a 429 from the provider
    When the composer receives the error
    Then the pill reads "Provider returned 429: <reason>" with a red tint
    And clicking the pill opens a popover showing Status, Provider, Model, and Reason rows

  Scenario: Validation error surfaces the last failed query
    Given the model returned three queries in a row that all failed to parse
    When the composer receives the error
    Then the pill reads "AI's reply didn't match the trace query syntax. Try rephrasing."
    And the details popover shows the parse error and the last produced query

  Scenario: Unknown error degrades to message-only
    Given a tRPC-layer error reaches the composer with no `details` payload
    When the composer renders the error
    Then the pill shows the message as a tooltip on hover (no expand affordance)
    And no popover opens on click

  # The FloatingAiBar portal covers the docked search bar while AI mode is
  # active, so an error that only renders in the docked bar's banner is
  # invisible exactly when the user is looking for it. The floating bar owns
  # its own error surface: the tip row under the input swaps to the error
  # pill the moment a failure lands, and stays until the prompt changes or
  # AI mode closes.

  Scenario: Provider error is visible while the FloatingAiBar is open
    Given the user is in AI mode with the FloatingAiBar open
    When the AI search request fails with a provider error
    Then the row under the floating input swaps from the rotating tip to a red error pill
    And the pill shows the curated error message
    And the composer stays open so the user can rephrase or bail out

  Scenario: Provider config errors point the user at Model Providers settings
    Given the AI search request fails with a provider error (e.g. 404 "Resource not found")
    When the floating bar renders the error
    Then the error row includes a "Review model providers" link to /settings/model-providers
    And the message names the model that failed when the backend knows it

  Scenario: Editing the prompt clears the floating error row
    Given the floating bar shows an error pill
    When the user edits the prompt text
    Then the error row swaps back to the rotating tip

  Scenario: The floating error row can be dismissed
    Given the floating bar shows an error pill
    When the user clicks the pill's dismiss button
    Then the error clears, matching the docked banner's dismiss

  Scenario: The floating error strip never blocks the UI underneath
    Given the floating bar shows an error pill
    Then only the pill itself takes pointer events
    And the rest of the strip's width stays click-transparent


# ─────────────────────────────────────────────────────────────────────────────
# CHIP LABELS, WITH THE ID IN THE TOOLTIP
# ─────────────────────────────────────────────────────────────────────────────
# Filter chips render the human-readable name of the value (evaluator
# name, topic name, etc.) on top of the underlying id — but the field
# prefix is always part of the overlay, so the chip reads as
# "evaluator:Policy Check", never a bare "Policy Check". The chip's size
# does not depend on pointer state: the id is reachable through the
# tooltip and through clicking the chip, never by swapping the visible
# text. The query language is unchanged — the document still holds the
# id, search matching is still id-only. Names exist for discovery and
# reading comfort only.

Rule: Chip labels are field-qualified and never resize on hover
  When a facet returns a `label` for a topValue, the chip paints
  "field:label" on top of the id and keeps that text in every pointer
  state. The raw id is surfaced through the chip's tooltip, which costs
  no layout, so the remove button stays where the user aimed.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with an evaluator named "Policy Check"

  Scenario: Evaluator chip keeps the field prefix and reads as the name
    Given the search bar contains "@evaluator:eval_abc123"
    Then the chip's visible text reads "evaluator:Policy Check"
    And the underlying document text is still "@evaluator:eval_abc123"

  Scenario: At rest the chip hugs the label, reserving no id-width space
    Given the search bar contains "@evaluator:eval_abc123" labeled "Policy Check"
    Then the chip is only as wide as "evaluator:Policy Check"
    And no empty space is reserved for the longer id before the remove button

  Scenario: Hovering the chip changes neither its text nor its width
    Given the search bar contains "@evaluator:eval_abc123"
    When the user hovers the chip
    Then the chip still reads "evaluator:Policy Check"
    And the chip's width is unchanged

  Scenario: Hovering the remove button leaves the chip's geometry alone
    Given the search bar contains "@evaluator:eval_abc123"
    When the user moves the pointer onto the chip's remove button
    Then the remove button does not move
    And a single click removes the filter

  Scenario: The tooltip carries the raw id
    Given the search bar contains "@evaluator:eval_abc123" labeled "Policy Check"
    When the user rests the pointer on the chip
    Then the tooltip reads "evaluator:eval_abc123 — click to change value"
    And the placeholder and the live editor show the same tooltip

  Scenario: The placeholder and live editor paint an identical chip
    Given the search bar contains "@evaluator:eval_abc123" on cold load
    When the user clicks into the bar and the live editor mounts
    Then the chip keeps the same size and position — no reflow on hand-off

  Scenario: A label equal to the id renders without overlay
    Given the search bar contains "@status:error"
    Then no label overlay is rendered (the id is already human-readable)
    And the chip just reads "@status:error"

  Scenario: Typed query language matches only the id
    When the user types "policy check" (the evaluator's label) into the search bar
    Then no autocomplete row matches it
    And the query is treated as free text — not as a filter on @evaluator

  Scenario: Labels become available after facets land
    Given the chips render before the discover query completes
    When the facets payload arrives
    Then the chips that have a label receive their overlay
    And no other state (cursor, selection, scroll) is disturbed


# ─────────────────────────────────────────────────────────────────────────────
# SEARCH BAR INPUT — KEYBOARD & SUGGESTION MODEL
# ─────────────────────────────────────────────────────────────────────────────
# Defines the precise keyboard behaviour around the autocomplete dropdown.
# Core rule: the dropdown is open if and only if the cursor sits inside an
# active token of shape @partial, @field:, or @field:partial — meaning no
# whitespace between the @ and the cursor. Whitespace closes it.
# Enter is contextual: dropdown open → accept, dropdown closed → submit.
# Blur keeps the text and searches nothing; Enter is the one way out.

Rule: Dropdown open and close based on cursor position
  The autocomplete dropdown is bound to cursor context, not focus alone.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Empty focused editor opens the field-name dropdown
    When the user focuses the empty search bar
    Then the dropdown opens in field-name mode listing every known field

  Scenario: Typing @ keeps the field-name dropdown open
    Given the search bar is empty and focused
    When the user types "@"
    Then the dropdown stays open in field-name mode
    And the @ sigil is stripped at parse time (it is purely an input affordance)

  Scenario: Typing a partial field name filters the dropdown
    Given the search bar is empty and focused
    When the user types "@mo"
    Then the dropdown shows "model" as a matching field

  Scenario: Typing @field: opens the value dropdown
    Given the search bar is empty and focused
    When the user types "@status:"
    Then the dropdown opens in value mode for field "status"
    And the dropdown lists known values for "status"

  Scenario: Typing whitespace inside a token closes the dropdown
    Given the search bar contains "status" and the dropdown is open
    When the user types " " (space)
    Then the dropdown closes (whitespace ends the active token)

  Scenario: Cursor moving out of an @-token closes the dropdown
    Given the search bar contains "@status:error AND foo" with cursor inside "@status:error"
    When the user moves the cursor with the arrow keys to a position outside the @-token
    Then the dropdown closes

  Scenario: Cursor moving back into an @-token reopens the dropdown
    Given the search bar contains "@status:error" and the cursor is after the trailing space
    When the user moves the cursor back into the value "error"
    Then the dropdown reopens in value mode for field "status"

  Scenario: Free text input never opens the dropdown
    Given the search bar is empty and focused
    When the user types "model is broken"
    Then the dropdown stays closed throughout

  @unit
  Scenario: The field list opens for every clause, not only the first
    Given the search bar holds a chip and the space after it, which the editor writes as a non-breaking space
    When the user types the next field name
    Then the dropdown opens in field-name mode on that name
    And the same holds for its value, because a non-breaking space ends a token the way a space does


Rule: Enter is contextual based on dropdown state
  Enter accepts when the dropdown is open; Enter submits when it is closed.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Enter accepts the highlighted suggestion when dropdown is open
    Given the search bar contains "@stat" and the dropdown highlights "status"
    When the user presses Enter
    Then the input becomes "@status:"
    And the dropdown reopens in value mode for field "status"
    And the query is NOT submitted

  Scenario: Enter accepts a value suggestion and inserts a trailing space
    Given the search bar contains "@status:" and the dropdown highlights "error"
    When the user presses Enter
    Then the input becomes "@status:error " with a trailing space
    And the dropdown closes
    And the query is NOT submitted

  Scenario: Enter submits when the dropdown is closed
    Given the search bar contains "@status:error " (trailing space) and the dropdown is closed
    When the user presses Enter
    Then the query "@status:error" is submitted

  Scenario: Two consecutive Enters from a value-mode dropdown picks first value and submits
    Given the search bar contains "@status:" and the dropdown is open
    When the user presses Enter
    And the user presses Enter again
    Then the query "@status:error" is submitted

  Scenario: Three consecutive Enters from @ picks first field, first value, and submits
    Given the search bar contains "@" and the dropdown is open
    When the user presses Enter, Enter, and Enter in sequence
    Then a query of the form "@<first-field>:<first-value>" is submitted

  @integration
  Scenario: Enter on free text submits
    Given the search bar contains "refund" and the dropdown is closed
    When the user presses Enter
    Then the text "refund" is submitted to the search router
    And nothing is applied by the editor itself

  @integration
  Scenario: Enter on empty input clears the AST
    Given the search bar is empty and focused
    When the user presses Enter
    Then the AST is cleared


Rule: Tab and click mirror Enter for suggestion accept
  Tab and click are alternative ways to accept a highlighted suggestion.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Tab accepts the highlighted suggestion the same way Enter does
    Given the search bar contains "@stat" and the dropdown highlights "status"
    When the user presses Tab
    Then the input becomes "@status:"
    And the dropdown reopens in value mode for field "status"

  Scenario: Tab on a value suggestion inserts trailing space and closes dropdown
    Given the search bar contains "@status:" and the dropdown highlights "error"
    When the user presses Tab
    Then the input becomes "@status:error " with a trailing space
    And the dropdown closes

  Scenario: Clicking a suggestion accepts it the same way Enter does
    Given the search bar contains "@stat" and the dropdown shows "status"
    When the user clicks the "status" suggestion
    Then the input becomes "@status:"
    And the dropdown reopens in value mode for field "status"

  Scenario: Tab when dropdown is closed is a no-op inside the editor
    Given the search bar contains "status:error" and the dropdown is closed
    When the user presses Tab
    Then handleKey returns noop and the browser's native focus traversal runs
    And the text stays in the bar, unsearched, until Enter


Rule: Escape is hierarchical
  Escape closes the dropdown first; only when the dropdown is already closed does Escape blur the editor.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Escape closes the dropdown without losing focus or text
    Given the search bar contains "@status:err" and the dropdown is open
    When the user presses Escape
    Then the dropdown closes
    And the editor is still focused
    And the text remains "@status:err"

  Scenario: Escape with dropdown closed blurs the editor without searching
    Given the search bar contains "@status:error" and the dropdown is closed
    When the user presses Escape
    Then the editor blurs
    And the text "@status:error" stays in the bar, unsearched

  Scenario: Escape then Enter submits the literal typed text
    Given the search bar contains "@status:err" and the dropdown is open
    When the user presses Escape
    And the user presses Enter
    Then the query "@status:err" is submitted as typed


Rule: Leaving the search bar is not a search
  Blur, whatever caused it (clicking out, tabbing out, a programmatic focus
  change), keeps the typed text where it is and searches nothing. Enter is
  the one way out. A store change from outside while the bar is unfocused
  (a facet click) replaces the unsent text with the applied query.
  The answer to the user's own Enter is applied to the bar even while it
  keeps focus, as long as the text is still what was submitted. Clear is the
  user's own instruction rather than a store change, so it empties the bar
  whether or not it has focus, and whether or not the text was submitted.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  @integration
  Scenario: Leaving the search bar keeps the text without searching
    Given the search bar contains "annoyed users" and is focused
    When the user clicks outside the search bar
    Then the editor blurs
    And the text "annoyed users" stays in the bar
    And nothing is submitted or applied

  Scenario: Tabbing out of the search bar keeps the text
    Given the search bar contains "@status:error" and is focused
    When the user presses Tab with the dropdown closed
    Then the text stays in the bar, unsearched

  Scenario: A sidebar click after typing applies the sidebar's query
    Given the search bar contains "@status:error" (unsubmitted) and is focused
    When the user clicks a sidebar checkbox for "@model:gpt-4o"
    Then the applied query is "@model:gpt-4o"
    And the bar shows "@model:gpt-4o": the unsent text is replaced by the applied query

  Scenario: Enter with invalid syntax shows the parse error and preserves the text
    Given the search bar contains "@status:" with no value
    When the user presses Enter
    Then the search bar shows a red outline with the parse error message
    And the text "@status:" is preserved for the user to fix

  Scenario: Enter is idempotent
    Given the search bar contains "@status:error" and is focused
    When the user presses Enter twice
    Then the applied query is "@status:error" and the AST identity does not churn

  @integration
  Scenario: Clear empties the bar even while the bar has focus
    Given the search bar contains "annoyed users" and is focused
    When the user clicks Clear
    Then the bar is empty
    And text the user never submitted is emptied the same way, though the applied query was already empty


Rule: Suggestion accept replaces only the active token
  Accepting a suggestion never disturbs surrounding clauses.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Accepting a value preserves preceding clauses
    Given the search bar contains "@model:gpt-4o AND @stat" with the dropdown open on "status"
    When the user presses Enter
    Then the input becomes "@model:gpt-4o AND @status:"
    And the dropdown reopens in value mode for field "status"

  Scenario: Accepting a value preserves following clauses
    Given the search bar contains "@stat AND @model:gpt-4o" with the cursor in "@stat" and the dropdown open on "status"
    When the user presses Enter
    Then the input becomes "@status: AND @model:gpt-4o"
    And the dropdown reopens in value mode for field "status"


Rule: Page-level focus shortcut
  The slash key focuses the search bar from anywhere on the page.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Slash from outside any input focuses the editor
    Given no input or contenteditable is focused
    When the user presses "/"
    Then the search bar receives focus
    And no "/" character is inserted into the editor

  Scenario: Slash inside another input does nothing special
    Given a different input field is focused
    When the user presses "/"
    Then a "/" is typed into that input as normal
    And the search bar does not steal focus


# ─────────────────────────────────────────────────────────────────────────────
# SUBJECTS GROUP — IDENTITY-AXIS FACETS
# ─────────────────────────────────────────────────────────────────────────────
# The Subjects group answers "who or what is this trace about?" — the user,
# conversation thread, paying customer, and (when produced by a simulator)
# the scenario run that emitted the trace. Splits these out of the Trace
# block so the sidebar reads as two distinct axes: trace-shape vs identity.

Rule: Subjects sidebar group
  Identity-axis facets sit in their own Subjects group between Trace and Span.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with user, conversation, customer, and scenario data

  Scenario: Subjects group renders between Trace and Span
    When the Observe page loads
    Then a "Subjects" group is visible in the filter sidebar
    And it sits between the Trace group and the Span group

  Scenario: Subjects group lists user, conversation, customer, scenarioRun in that order
    When the Observe page loads
    Then the Subjects group contains the User, Conversation, Customer, and Scenario run sections in that order

  Scenario: User and Conversation no longer appear in the Trace group
    When the Observe page loads
    Then no "User" or "Conversation" sections appear under the Trace group
    And those sections appear under the Subjects group instead

  Scenario: Customer facet filters by langwatch.customer_id
    When the user selects a customer value under Subjects
    Then the search bar shows "@customer:<id>"
    And the trace table filters to traces matching that customer ID

  Scenario: ScenarioRun facet filters simulator-produced traces
    Given the project has traces from scenario runs
    When the user selects a scenario run value under Subjects
    Then the search bar shows "@scenarioRun:<id>"
    And the trace table filters to traces emitted by that scenario run

  Scenario: has and none toggles work for customer
    When the user types "@has:customer" and presses Enter
    Then only traces with a non-empty langwatch.customer_id are shown
    When the user types "@none:customer" and presses Enter
    Then only traces without a langwatch.customer_id are shown


# ─────────────────────────────────────────────────────────────────────────────
# DYNAMIC ATTRIBUTE PREFIXES — TRACE / SPAN / EVENT
# ─────────────────────────────────────────────────────────────────────────────
# Three dynamic-prefix namespaces let users filter on any attribute key
# present in the data without registering it up front:
#   trace.attribute.<key>:<value>   — direct match on trace_summaries.Attributes
#   span.attribute.<key>:<value>    — any-span match on stored_spans.SpanAttributes
#   event.attribute.<key>:<value>   — any-event match on stored_spans.Events.Attributes
# A legacy `attribute.<key>` form aliases trace.attribute.<key>; new UIs
# should suggest the namespaced form.

Rule: Dynamic attribute prefix discovery
  Typing one of the dynamic prefixes opens a key-discovery dropdown listing
  attribute keys actually present in the time window.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with trace, span, and event attributes

  Scenario: Field-mode dropdown surfaces dynamic prefixes as first-class entries
    When the user opens the search bar dropdown in field mode
    Then "trace.attribute.<key>", "span.attribute.<key>", and "event.attribute.<key>" appear as suggestion rows
    And each row is grouped under its respective Trace / Span / Event header

  Scenario: Typing trace.attribute. opens a key-discovery dropdown
    When the user types "trace.attribute." in the search bar
    Then the dropdown lists discovered trace-attribute keys ranked by frequency

  Scenario: Typing span.attribute. opens span-attribute key discovery
    When the user types "span.attribute." in the search bar
    Then the dropdown lists discovered span-attribute keys ranked by frequency

  Scenario: Typing event.attribute. opens event-attribute key discovery
    When the user types "event.attribute." in the search bar
    Then the dropdown lists discovered event-attribute keys ranked by frequency

  Scenario: Typing a dynamic-prefix key with colon opens value-mode for that key
    When the user types "trace.attribute.langwatch.origin:" in the search bar
    Then the dropdown opens in value mode for that key
    And the dropdown lists the most-frequent values for that attribute key

  Scenario: Wildcard glob in a dynamic-prefix value matches by prefix
    When the user types "trace.attribute.langwatch.origin:appl*" and presses Enter
    Then traces whose langwatch.origin attribute starts with "appl" are shown

  Scenario: Legacy attribute. form parses but is not suggested
    When the user types "attribute.langwatch.origin:application" and presses Enter
    Then the query parses to the same SQL as "trace.attribute.langwatch.origin:application"
    But the field-mode dropdown does not suggest the bare "attribute." prefix


Rule: Dynamic prefix sidebar parity
  Discovered attribute keys also surface as expandable sections in the sidebar.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with trace, span, and event attributes

  Scenario: Trace attributes section lives in the Trace group
    Then a "Trace attributes" section appears in the Trace group
    And expanding a key reveals its top values with counts
    And toggling a value writes "@attribute.<key>:<value>" into the search bar

  Scenario: Span attributes section lives in the Span group
    Then a "Span attributes" section appears in the Span group
    And toggling a value writes "@span.attribute.<key>:<value>" into the search bar

  Scenario: Event attributes section lives in the Trace group alongside event names
    Then an "Event attributes" section appears in the Trace group
    And toggling a value writes "@event.attribute.<key>:<value>" into the search bar


Rule: Attribute sections list values from their own attribute store
  Each attribute flavour is backed by a different ClickHouse column
  (trace.attribute → trace_summaries.Attributes, span.attribute →
  stored_spans.SpanAttributes, event.attribute → stored_spans.Events.Attributes).
  Expanding a key must list values read from that flavour's own store — a
  span- or event-attribute key whose values only exist on spans/events must
  not come back empty because the lookup went to the trace-level map.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with trace, span, and event attributes

  @unit
  Scenario: Expanding an event-attribute key lists values observed on events
    Given events carry the attribute "event.metrics.vote" with values "1" and "-1"
    And no trace-level attribute named "event.metrics.vote" exists
    When the user expands the "event.metrics.vote" key in the Event attributes section
    Then the value list shows "1" and "-1"

  @unit
  Scenario: Expanding a span-attribute key lists values observed on spans
    Given spans carry the attribute "gen_ai.request.model" with value "gpt-5-mini"
    And no trace-level attribute named "gen_ai.request.model" exists
    When the user expands the "gen_ai.request.model" key in the Span attributes section
    Then the value list shows "gpt-5-mini"

  Scenario: A listed event-attribute value round-trips verbatim into the filter
    Given events carry the attribute "event.metrics.vote" with the stored string "1"
    When the user toggles the listed value "1" under "event.metrics.vote"
    Then the search bar shows "event.attribute.event.metrics.vote:1"
    And the filter value is the stored string unmodified — never reformatted


Rule: Event filtering is reachable on the default sidebar
  A fresh profile lands on comfortable density; the Event name section and
  the Event attributes section must be part of that default set so feedback
  events (thumbs_up_down and friends) are filterable without configuration.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the user has never changed density
    And the project has traces with events carrying attributes

  @unit
  Scenario: Event name and Event attributes sections show on the comfortable default
    Given the user has never changed facet visibility
    Then the sidebar shows the "Event name" section
    And the sidebar shows the "Event attributes" section

  @unit
  Scenario: Span attributes stays behind the facet picker on comfortable density
    Given the user has never changed facet visibility
    And the project has traces with span attributes
    Then the sidebar does not show the "Span attributes" section
    But the facet picker still offers "Span attributes"

  Scenario: Users who previously hid the Event name section keep it hidden
    Given the user explicitly hid the "Event name" section earlier
    And no event filter is active in the query
    Then the sidebar does not show the "Event name" section


Rule: Event rows drill down into their metric values
  Each event-name row in the Event name section expands inline — like the
  evaluator drilldown — to show the metric values observed for that event
  type, with counts, sourced from the same discover payload (no extra query
  per click).

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces with "thumbs_up_down" events carrying "event.metrics.vote" values "1" and "-1"

  @unit @integration
  Scenario: Expanding the thumbs_up_down row shows its vote values with counts
    When the user expands the "thumbs_up_down" row in the Event name section
    Then the drilldown lists "vote" values "thumbs up" and "thumbs down" with their counts
    And no additional facet query is fired by the expansion

  @integration
  Scenario: Event rows carry exactly the metric values their events recorded
    Given the project also has events that carry attributes but no metric values
    When the sidebar loads the Event name section
    Then every event name is listed with its count
    And the "thumbs_up_down" row carries its vote values with their counts
    And rows for events without metric values carry no drilldown values

  @regression @integration
  Scenario: The Event name section loads when events carry large payloads
    Given most of the project's events carry large attribute payloads and no metric values
    When the sidebar loads the Event name section
    Then the section loads with every event name and the vote drilldown

  @regression @integration
  Scenario: Listing event names does not read their payload values
    Given most of the project's events carry large attribute payloads and no metric values
    When the sidebar loads the Event name section
    Then the read fits a memory budget that reading the payloads as well exceeds

  @unit @integration
  Scenario: Event metric values follow the same trace filter as the event name counts
    Given a search filter narrows the traces in view
    When the sidebar loads the Event name section
    Then both the event name counts and their vote drilldown come from the filtered traces only

  # The vote is stored as 1 / 0 / -1, which reads as nothing in a sidebar.
  # Only the label is humanised — the value the filter carries stays the
  # stored string, so the round-trip is unaffected. Every other metric,
  # named by whoever sent it, has no such mapping and shows as stored.
  # (Metric values are numbers everywhere — see `eventSchema.metrics`, a
  # record of string to number — so "as stored" always means a decimal.)
  @integration
  Scenario: A metric with no human name shows its stored value
    Given "checkout_survey" events carry "event.metrics.stars" with value "4"
    When the user expands the "checkout_survey" row in the Event name section
    Then the drilldown lists that value as "4"

  @integration
  Scenario: Clicking a vote value on an already-active event row applies a single event-attribute filter
    Given "event:thumbs_up_down" is already an active filter
    When the user clicks the vote value shown as "thumbs down" in the thumbs_up_down drilldown
    Then the search bar shows "event:thumbs_up_down AND event.attribute.event.metrics.vote:-1"
    And no additional "event" clause is added to the query

  # Without the event anchor, "event.attribute.event.metrics.vote:-1" alone
  # would match a trace carrying that value under a completely different
  # event type — a metric that never happened on "thumbs_up_down" would still
  # pass. Adding the anchor keeps the picked value scoped to the row the user
  # actually expanded.
  @integration
  Scenario: Clicking a vote value on an inactive event row scopes the filter to that event first
    Given the "thumbs_up_down" row is not yet an active filter
    When the user expands the row and clicks the vote value shown as "thumbs down"
    Then the search bar shows "event:thumbs_up_down AND event.attribute.event.metrics.vote:-1"

  # Known limitation, accepted: the anchor added above is not taken back when
  # the metric clause is cleared. A click on an inactive row adds TWO clauses
  # but the value's include/exclude/off cycle only ever removes ONE, so
  # clearing the metric leaves "event:thumbs_up_down" behind — an event
  # filter the user never picked directly. Withdrawing it safely means
  # tracking that WE added it and that no other metric under that event is
  # still active; until then the leftover clause stays visible as an active
  # Event name row and one click clears it. This matches how the evaluator
  # drilldown already behaves: buildGroupClause always emits the anchor first
  # and returns it bare when every sub-condition is gone
  # (evaluatorGroup.ts:216,229), so a cleared evaluator group leaves
  # "evaluator:X" behind in the same way.
  #
  # NOTE ON QUOTING: the strings above carry no "@" prefix, unlike most
  # scenarios in this file. "@" is an input sigil only — normalizeQueryString
  # strips it at token start (parse.ts:153-156) and `serialize` never re-adds
  # it (parse.ts:98), so a facet click yields "event:x", not "@event:x". The
  # bound tests already assert the un-prefixed form (filterStore.unit.test.ts
  # :94-96 expects "(origin:sample OR origin:application)"). The "@" spellings
  # elsewhere in this file are inaccurate and predate this Rule.
  @integration
  Scenario: Clearing the metric leaves the event anchor it added behind
    Given the user clicked a vote value on the inactive "thumbs_up_down" row
    When the user cycles that same vote value back off
    Then the search bar still shows "event:thumbs_up_down"

  # Known limitation, accepted: once TWO DIFFERENT events are both active,
  # each one's attribute clause still ANDs as an independent trace-scoped
  # subquery — they may match different events in the same trace. Same-event
  # pairing would need new filter grammar and is out of scope here.
  @integration @unimplemented
  Scenario: The drilldown filter is trace-scoped, not same-event-scoped
    Given a trace has a "thumbs_up_down" event with vote "1" and another event with vote "-1"
    When the user clicks the vote value "-1" in the thumbs_up_down drilldown
    Then that trace still matches the resulting query

  @integration
  Scenario: An event type with no metrics shows no drilldown affordance
    Given the project has "custom_marker" events carrying no event.metrics attributes
    Then the "custom_marker" row shows no expand affordance


Rule: Unknown field handling for typo'd prefixes
  A typo in a dynamic prefix (e.g. "atrace.attribute.x") produces a clear
  parse error rather than a silent empty result.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Typo'd prefix shows the parse error and preserves input
    When the user types "atrace.attribute.x:foo" and presses Enter
    Then the search bar shows a red outline with "Unknown field: atrace.attribute.x"
    And the typed text is preserved for the user to fix
    And no query is executed

  Scenario: Typo'd prefix dropdown surfaces a did-you-mean suggestion
    When the user types "atrace.attribute." in the search bar
    Then the dropdown surfaces "trace.attribute.<key>" as a "Did you mean?" suggestion


# ─────────────────────────────────────────────────────────────────────────────
# EDITING EXISTING TOKENS — DROPDOWN REOPENS IN-PLACE
# ─────────────────────────────────────────────────────────────────────────────
# Most search-bar work today happens by editing existing chips. Placing the
# cursor inside an already-typed token must reopen the dropdown for that
# token's mode (field vs value vs dynamic-prefix key) — including for
# dynamic prefixes, which is the path the sidebar tooling and saved-query
# loading both produce.

Rule: Editing an existing token reopens the dropdown
  The dropdown follows the cursor — placing it inside any existing token
  opens the right mode for that token's shape.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  Scenario: Cursor inside the field part of a static chip opens field mode
    Given the search bar contains "@status:error"
    When the user clicks inside "stat" of the field name
    Then the dropdown reopens in field mode with query "stat"

  Scenario: Cursor inside the value of a static chip opens value mode
    Given the search bar contains "@status:error"
    When the user clicks inside "err" of the value
    Then the dropdown reopens in value mode for field "status" with query "err"
    And the dropdown lists known values for "status"

  Scenario: Cursor inside the value of a dynamic trace-attribute chip opens value mode for that key
    Given the search bar contains "@trace.attribute.langwatch.origin:application"
    When the user clicks inside "app" of the value
    Then the dropdown reopens in value mode for field "trace.attribute.langwatch.origin" with query "app"
    And the dropdown lists discovered values for that attribute key

  Scenario: Cursor inside the key part of a dynamic trace-attribute chip opens key discovery
    Given the search bar contains "@trace.attribute.langwatch.origin:application"
    When the user clicks inside "lang" of the key
    Then the dropdown reopens in key-discovery mode for the trace.attribute prefix
    And the dropdown lists matching trace-attribute keys

  Scenario: Cursor inside the value of a dynamic span-attribute chip opens value mode
    Given the search bar contains "@span.attribute.gen_ai.request.model:gpt-4o"
    When the user clicks inside "gpt" of the value
    Then the dropdown reopens in value mode for field "span.attribute.gen_ai.request.model" with query "gpt"

  Scenario: Cursor inside the value of a dynamic event-attribute chip opens value mode
    Given the search bar contains "@event.attribute.exception.type:ValueError"
    When the user clicks inside "Value" of the value
    Then the dropdown reopens in value mode for field "event.attribute.exception.type" with query "Value"

  Scenario: Wildcard-only value still opens value mode
    Given the search bar contains "@trace.attribute.langwatch.origin:*"
    When the user clicks inside the value
    Then the dropdown reopens in value mode for that key
    And the dropdown lists every discovered value for that key

  Scenario: Cursor moves out of the token via arrow keys closes the dropdown
    Given the search bar contains "@trace.attribute.langwatch.origin:application" with the dropdown open
    When the user presses the right arrow until the cursor sits past the token
    Then the dropdown closes


# ─────────────────────────────────────────────────────────────────────────────
# ENTER ROUTES A SENTENCE
# ─────────────────────────────────────────────────────────────────────────────

Rule: Enter routes a sentence
  Enter is the only way a typed text leaves the search bar. A text made of
  `field:value` terms is applied as typed, with no request. A text with bare
  words is a sentence, and `tracesV2.routeSearch` decides what it is: a
  filter the query language can express, a judgement each trace needs (an
  Instant Eval), a literal phrase, or a question for Langy. The classifier
  makes the call in one category question over the sentence and a line of
  context (lens, window, the filter fields, the evaluators and events the
  project has); a deployment without the classifier asks the FAST model to
  decide and build in one call; a deployment with neither searches the
  phrase and says why. Routing is counted on a metric and never metered.
  A failure on the way is a phrase search, never an error state in the bar.
  See dev/docs/adr/139-trace-search-routes-on-enter.md.

  Background:
    Given the user is authenticated with "traces:view" permission
    And the project has traces

  # The two halves are rejoined with AND, so a word the writer put under an OR
  # would come back meaning something else than they typed.
  # A rejected key makes the provider's own response body the credential, so
  # the log line gets the same curation the customer-facing disclosure gets.

  Rule: A facet is counted under the query with its own field left out

    @unit
    Scenario: The facet's own terms are dropped and the rest kept
      Given a query naming the status facet and another field
      When the query is rewritten for the status facet's count
      Then the status terms are gone and every other term is kept
      And a field that merely shares the prefix is left alone
      And a query that named only that facet becomes empty

    @unit
    Scenario: A facet term under a NOT over an OR group is removed with the rest
      Given a query negating an OR group that names the facet, which reads as an AND
      When the query is rewritten for that facet's count
      Then the negated group no longer carries the facet's term

    @unit @integration
    Scenario: A facet whose term an OR joins to other terms counts under the whole query
      Given a query joining the facet's term to another field's by an OR, or by an AND under a NOT
      When the facet's counts are computed
      Then the facet is counted under the whole query, as the table is
      And a facet joined to the rest by AND still drops its own terms

  Rule: The Explorer leaves Langy's own turns out unless the query names an origin

    @unit
    Scenario: The list leaves out Langy's turns by default
      Given a query that does not name the origin field
      When the Explorer's filter is compiled
      Then the Langy origin is excluded after the query's own terms
      And a trace with no origin still counts as the application's

    @unit
    Scenario: Naming an origin turns the default off
      Given a query naming the origin field, negated or not
      When the Explorer's filter is compiled
      Then nothing is hidden, so picking Langy shows Langy's turns
      And free text or an attribute holding the word does not count as naming it
