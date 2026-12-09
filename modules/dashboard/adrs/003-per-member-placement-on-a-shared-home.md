# ADR-003: Per-member placement of boards on a shared home (dashboards v4)

**Date:** 2026-12-09

**Status:** Accepted (2026-12-08, the product lead's approval of the v4 design: "sounds good,
build it!")

**Behavioural contract:** [Dashboards v4](../specs/dashboards-v4.feature)

**Keeps:** [ADR-002](./002-organization-wide-dashboards-area.md) decisions 4 (addresses never
change, no product-prefixed board routes) and 8 (every board has one home product).

## Context

ADR-002 gives every board one home product, and each product's sidebar lists the boards homed
there. The owner dropped stars on 2026-11-23 ("If it's in the project + product, it goes on the
sidebar"), so the Dashboards sidebar lists only "All dashboards".

Reviewing the v3 design, the product lead asked for five changes:

- Remove "Lives in <product>. Move it from Dashboards." from the New dashboard dialog.
- The Dashboards sidebar looks empty; a new board should land there.
- A star on each row of All dashboards puts the board in or out of the Dashboards sidebar.
- In Coding agents and LLM Ops, a board can be removed from the area without deleting it.
- Add existing should be the full dashboards table, not a short list.

The wording is personal: add the same dashboard there too "if you want", and "removing a
dashboard is not necessarily deleting it". The v4 design (a clickable mock, described in words in
the feature file) also adds a "Data from" picker, a share warning, a Langy chat per new board,
storing a board at Create, and an "All your data" source.

The design draws a board made from Coding agents at `/coding-agents/dashboards/...`. ADR-002
decision 4 rules out product-prefixed board routes.

`DashboardFavourite` already holds one row per member and board (`@@unique([userId,
dashboardId])`), stored against the board's owning project, with a repository, an API, and a
delete that clears a deleted board's stars. `DashboardSidebarOrder` already holds one member's
order per organisation and product.

## Decision

1. **The home stays shared.** A board's home product is a property of the board, the same for
   everyone, and every board keeps one (ADR-002 decision 8 holds). "Move to product…" still
   changes it, under the same rules.
2. **Stars, Add existing and Remove from <area> are per-member overlays on that home.** None
   changes the board, its home, its scope or another member's sidebar, and none needs edit
   rights: each needs only that the member may see the board.
   - A **star** puts a board in the member's Dashboards sidebar. A board made from the library's
     New dashboard is starred at once, so that sidebar is not empty. Stars **reuse
     `DashboardFavourite`**: it is already one row per member and board, stored against the
     owning project, which keeps ADR-002's "Favourites stay per project". A second star table
     would hold the same fact twice. The org-level read of a member's stars across the projects
     they read is new; template stars are not listed there.
   - **Add existing** lists a board in one area's sidebar (Coding agents or LLM Ops) for that
     member. **Remove from <area>** takes a board out of it for that member, until they add it
     back. A member's area is: boards homed there that they may see (ADR-002), less their
     removals, plus their additions they may still see. These are new per-member facts, keyed by
     member, organisation and product, like `DashboardSidebarOrder`; the build commit decides
     between extending that table and a new one. Either is an expand-only migration.
3. **Boards keep their own address; the chrome comes from where the member came from.** No
   product-prefixed board routes are added (ADR-002 decision 4 holds); the mock's
   `/coding-agents/dashboards/...` addresses are not built. A board opened from a sidebar, or
   made from its "+", draws that sidebar's product chrome; from All dashboards or the Dashboards
   sidebar it draws the Dashboards chrome. Where the member came from travels with the
   navigation, not in the address. A board opened by its address alone (a link, a new tab) draws
   its home product's chrome, as before.
4. **The sidebar menu keeps only "Remove from <area>"; Add existing has no star column.** The
   design's "Shows in…" (tick every product whose sidebar lists a board) is not built: per member
   it repeats Add existing and Remove from <area>, and shared it would be an organisation-curated
   list (rejected below). The star belongs to the Dashboards sidebar only; a star column inside
   "Add to Coding agents" would read as adding to Coding agents.
5. **Data from is one setting of the board.** An editor picks the board's source (a project, the
   member's own coding agents, Gateway traffic, Governance); everyone who opens the board reads
   that source under their own permissions, so a reader who may not read it sees the layout with
   no data. A board whose source was never picked reads as ADR-002 says. Where the setting is
   stored is the build commit's call, by the expand-only rule. "Gateway traffic" and "All your
   data" read Gateway traces in the governance project, so they wait for the security review of
   ADR-002 decision 11; their scenarios are tagged `@security @unimplemented` until it passes.
6. **Create stores the board at once.** The New dashboard dialog's Create stores the board in one
   write before it opens, so it is listed and starred straight away. The unsaved new board of
   dashboards-v2 AC162 remains only where a board still opens without the dialog.

## Consequences

- Two members can see different sidebars for the same product. The shared home is the default;
  each member's overlays sit on top of it.
- Stars made before v4, which were LLM Ops pins with the area off, show in the Dashboards
  sidebar. Starring in Dashboards also pins in that older LLM Ops sidebar, since it is one row.
- A link copied from the address bar opens in the board's home product, not in the sender's
  sidebar.
- A removal holds when the board is renamed, edited or moved away and back.
- An empty board made by Create stays until it is deleted; nothing is thrown away on leaving.
- A shared board can read data only its author may read. The share warning says so before it
  is shared, and a reader who may not read it is told why and offered a copy on their own data.

## Alternatives

**Purely per-member area lists.** Each member's sidebars would be only what they placed there.
Rejected: a board would have no shared home, which drops ADR-002 decision 8, and a colleague's
new Organization board would reach nobody's sidebar until each member placed it.

**Organisation-curated area lists.** One list per area that everyone sees. Rejected: the product
lead's wording is personal, and no organisation-level permission exists to decide who may curate
(ADR-002 decision 8, amended).

**"Shows in…", one board in several products' sidebars for everyone.** Rejected: a board with
several shared homes breaks decision 8, and the per-member form is Add existing and Remove from
<area>.

**Product-prefixed board routes** (`/coding-agents/dashboards/<id>`). Rejected by ADR-002
decision 4: an address would change on a move and old links would break.

**A new star table per member and organisation.** Rejected: `DashboardFavourite` already holds
one star per member and board.
