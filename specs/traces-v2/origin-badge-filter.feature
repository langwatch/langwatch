# Origin badge — click to filter
#
# Implementation:
#   modules/trace/browser/src/ui/sections/explorer/trace-table/registry/cells/trace/simple-cells.tsx (OriginCell)
#   modules/trace/browser/src/ui/blocks/explorer/trace-table/registry/cells/filter-chip.tsx
#   modules/trace/browser/src/filter.store.ts (toggleFacet)
#
# Motivation (round 5): the Origin column rendered a static badge while the
# Model and Label cells were already click-to-filter chips. Make Origin
# consistent — clicking the badge toggles the `origin` facet.

Feature: Origin badge click to filter

  Background:
    Given the user is authenticated with "traces:view" permission
    And the trace table shows the Origin column

  @unit
  Scenario: Clicking the origin badge toggles the origin facet
    Given a trace row with an origin
    When the user clicks its origin badge
    Then the trace list filters by that origin
    And the row's trace drawer does not open from the same click

  # A second click on an included origin excludes it (NOT origin:x) through
  # the shared facet toggle every table chip uses; a third click clears it.
  @unimplemented
  Scenario: Clicking again removes the filter
    Given the list is filtered by an origin via its badge
    When the user clicks a badge for that same origin again
    Then the origin filter is removed

  @unit
  Scenario: A row with no origin is not a filter affordance
    Given a trace row with no origin value
    Then its origin cell renders a plain badge with no filter action

# Langy's own turns trace into the customer's project (ADR-061), stamped with
# origin "langy". They are not the customer's traffic: on a fresh guided
# project they would be the only rows, on an established one they sit between
# the real requests. The explorer leaves them out server-side unless the query
# names the origin field, so the user still reaches them through the origin
# facet or `origin:langy`. The origin facet keeps counting them so the pick is
# there to make.
#
# Implementation:
#   platform/app/src/server/app-layer/traces/hidden-origins.ts
#   platform/app/src/server/app-layer/traces/trace-list.service.ts (getList, getFacets, getNewCount)
#   platform/app/src/server/app-layer/traces/session-groups.service.ts
#   platform/app/src/server/api/routers/tracesV2.ts (list, sessions, facets, newCount)
#   platform/app/src/features/traces-v2/utils/originDisplay.ts
Rule: Langy's own turns stay out of the explorer until the origin is asked for

  @unit
  Scenario: The list leaves out Langy's turns by default
    Given a project with the customer's traces and Langy's own turns
    When the user opens the trace list with no origin term in the query
    Then the list, the Sessions lens and the new-traces count exclude the "langy" origin
    And the counts of every facet but origin exclude it too

  @unit
  Scenario: The origin facet still offers Langy
    Given a project with the customer's traces and Langy's own turns
    When the facet counts are read with no origin term in the query
    Then the origin facet counts the "langy" origin
    And its row reads "Langy"

  # A personal ("Me") project is its owner's own workspace, where Langy's turns
  # are their own traffic, so nothing is hidden there.
  @unit
  Scenario: A personal project shows Langy's turns
    Given the person's own personal project with Langy's turns in it
    When the explorer reads the list or the facet counts with no origin term
    Then no origin is hidden

  @unit
  Scenario: Naming an origin turns the default off
    Given the query names the origin field, with any value, negated or not
    When the explorer reads the list, the facets or the new-traces count
    Then no origin is hidden beyond what the query itself says

  # Issue #10121: reading one key of a trace's attributes loads all of them, so
  # hiding Langy that way ran search out of memory on large installs.
  @regression @integration
  Scenario: Hiding Langy's turns does not read every trace's attributes
    Given a project with many traces and some of Langy's own turns in the window
    When the explorer or the trace search hides the "langy" origin
    Then it finds Langy's turns by the origin stored on each trace's analytics row
    And it does not read any trace's attributes to do so

  @regression @integration
  Scenario: A search by last update still hides Langy's turns that occurred earlier
    Given one of Langy's own turns that occurred before the window and was updated inside it
    When the trace search reads traces by when they were last updated
    Then Langy's turn is still left out

  # Issue #10163: analytics keeps a trace's older rows until a merge, and a trace's
  # origin can change, so only its latest row decides whether it is hidden.
  @regression @integration
  Scenario: A trace whose origin moved away from Langy is listed
    Given a trace whose older analytics row says "langy" and whose latest says "application"
    And a trace whose older analytics row says "application" and whose latest says "langy"
    When the explorer or the trace search hides the "langy" origin
    Then the first trace is listed and counted
    And the second is left out

  # A search for one named trace read the origin of every trace in the window, so it
  # cost more the more traffic the project had.
  @regression @integration
  Scenario: A search that names its traces checks only those for a hidden origin
    Given a project with many traces in the window
    When the trace search names the ids it wants and hides the "langy" origin
    Then only the named traces are looked up by origin
    And it lists the same traces as when the whole window is looked up
    And it lists none of Langy's turns, whichever ids were named

  @unit
  Scenario: An export of selected traces checks only those for a hidden origin
    Given a person who selected traces in the list
    When they export the selection
    Then the count and every batch look only the selected traces up by origin

  @integration
  Scenario: A search whose named traces fit on one page counts them from that page
    Given a trace search that names no more ids than its page holds
    When it reads its first page
    Then the total is the number of traces on that page
    And no separate count is read
    But a search that names more ids than its page holds still counts them all

  @integration
  Scenario: Picking Langy in the origin facet shows the turns
    Given a project with one customer trace and one of Langy's own turns
    When the list is read with the default hidden origins
    Then only the customer trace is listed
    When the list is read with "origin:langy" and nothing hidden
    Then only Langy's turn is listed
