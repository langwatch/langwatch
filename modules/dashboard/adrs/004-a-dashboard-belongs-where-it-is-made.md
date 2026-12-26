# ADR-004: A dashboard belongs where it is made, and each widget names its projects

**Date:** 2026-12-23

**Status:** Accepted (2026-12-23, the owner's decision on the navigation picture)

**Behavioural contract:** [A dashboard belongs where you make it](../specs/dashboards-where-you-make-them.feature)

**Replaces in part:** [ADR-002](./002-organization-wide-dashboards-area.md) decision 8 ("every
board has one home product") and [ADR-003](./003-per-member-placement-on-a-shared-home.md)
decisions 2 and 5, with Revisions R3, R8, R9 and R11 as far as they put a star or a Data from
picker on a screen.

## Context

The New dashboard dialog asked for a product, a project and a scope, the dashboard header asked for
its data, and a star decided what the Dashboards sidebar listed. People could not say where a
dashboard was, nor whose data a chart showed.

## Decision

1. **A dashboard belongs to the product it was made in**, and in LLM Ops to the project. One made at
   the top of Dashboards belongs to no product and is listed only there. The dialog shows this and
   does not ask it.
2. **Who can see it** starts at Project in LLM Ops, at Only me in Coding agents and at the top of
   Dashboards, and at Organization in Gateway and Governance. Project stays an LLM Ops scope only.
3. **No Data from on the screen.** A widget reads the projects its queries name, else the project
   the dashboard is in. A widget added from the catalogue, a template or Langy reads the project the
   person is in; on a dashboard with no product, or whose saved Data from they can't use, they pick
   it when adding.
4. **Every widget says which project or projects it reads**, the dashboard's own included.
5. **The star leaves every screen where Dashboards is on for the organization.** Its code, API and
   rows stay, marked deprecated. Where Dashboards is on for one project only, or the organization's
   flag can't be read, the older sidebars are drawn and still offer Pin: LLM Ops lists only pinned
   dashboards there, so without it nothing could be added to that list.
6. **The heading over a product's dashboards opens the full page.** A separate Dashboards entry
   stays only where a sidebar has no such heading (2026-12-24). A sidebar closed to its icons shows
   Dashboards as an icon where that heading is, so both menus have one order (2026-12-25).

## Storage

- **No product** is the word `none` in the existing required text column `DashboardsV2.homeProduct`;
  the contract answers `null`. Nothing is migrated. Making the column nullable would have broken the
  release still serving during a rollout, whose client fails a whole list on one null; that release
  already reads a word it does not know as LLM Ops.
- **The project that stores a dashboard with no product** is the store project of ADR-002, decision
  3: the last-used project where the maker may create, else the first by name. `projectId` stays
  required, so every permission is asked exactly as before. No screen names it.
- **A saved Data from is read, never rewritten.** `DashboardsV2.dataFrom` still says what the widgets
  that name no project read, for each reader, so no figure changes. Copying it onto each widget
  would have needed a data step, and "All your data" and "Your coding agents" differ per reader, so
  no list of projects stored on a widget could hold them.

## Consequences

- A widget that names projects outside its dashboard's saved Data from used to be refused. It now
  reads them: only the picker could have widened the limit, and the card says what it reads. That
  limit was the screen's. What a reader may read is decided by the server on every run, whatever the
  dashboard or the widget says: each named project must be live, in the run's organization and one
  where the reader holds `analytics:view`, or the whole run is refused as not found
  (`LangWatchQLQueryScopeService.resolveMemberProjects`).
- A saved Data from the reader can't use, such as another member's coding agents, refuses only the
  widgets with a query that reads it, each as a whole. The others go to the server's check, and a
  copy keeps the projects they name; only "Duplicate with my data" drops them.
- The editor runs only what the saved widget would read: with a source the reader can't use, a query
  naming no project is not run.
- With a source the reader can't use, a new widget asks for its project first, from the catalogue, a
  template, the editor and Langy alike, and stores it by name. The project in view is never taken
  silently, and widgets already refused stay refused, with their reason.
- On a dashboard with no product the last project of a query can't be removed, since the query would
  fall back to the storing project. Elsewhere it falls back to the dashboard's own.
- A Coding agents dashboard, a copy included, is kept in the member's personal project, never in a
  team's. A widget added to an older copy a team's project stores names no project where the saved
  Data from is the member's own coding agents, so it reads what the others read.
- A widget is never put on a combined project, whose own data is empty: none is offered, and a save
  that adds one is refused, for admins too. A widget that already names one keeps it, so its other
  edits still save; putting it back after a delete or copying it is a new widget, and is refused.
- A copy's named projects are checked before it is made, since not every member who may create a
  dashboard may delete a half-made one.
- A dashboard with no product is never a project's My dashboard, nor where its Dashboards opens.
- Opening a project's Dashboards makes a member's first My dashboard in that project's LLM Ops,
  whose sidebar lists it. A personal project is found in Coding agents, which would not, so with
  Dashboards on for the organization none is made there: the full Dashboards page opens. One made
  there earlier still opens, and All dashboards lists it.
- A dashboard saved on a combined project shows a notice in place of its charts, the same to an
  editor and a viewer, since no screen can pick another source for it.
- Boards that were in a member's Dashboards sidebar only by a star leave it. They stay in their
  product's sidebar and on All dashboards.
- Who may edit an Organization dashboard with no product is still decided by a project nobody sees.
  If that confuses people, it needs its own owner rule, not a different storage project.
- Archiving the storing project hides the dashboard, as it does any other.
