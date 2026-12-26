# ADR-003: Per-member placement of boards on a shared home (dashboards v4)

**Date:** 2026-12-09

**Status:** Accepted (2026-12-08, the product lead's approval of the v4 design: "sounds good,
build it!")

**Behavioural contract:** [Dashboards v4](../specs/dashboards-v4.feature)

**Keeps:** [ADR-002](./002-organization-wide-dashboards-area.md) decision 8 (every board has one
home product), and decision 4 in part: a board's own address never changes.

**Amended:** decisions 1 to 5 by [Revisions (9 Dec 2026)](#revisions-9-dec-2026), which win where
they differ.

**Amended:** 2026-12-23 by [ADR-004](./004-a-dashboard-belongs-where-it-is-made.md): the star and the
Data from picker left the screen, and a board may belong to no product.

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

1. **The home stays shared.** (Revised R8; restored by R11.) A board's home
   product is a property of the board, the same for everyone, and every board keeps one
   (ADR-002 decision 8 holds). "Move to product…" still changes it, under the same rules.
2. **Stars, Add existing and Remove from <area> are per-member overlays on that home.** (Revised:
   they are one placement; storage is open.) None
   changes the board, its home, its scope or another member's sidebar, and none needs edit
   rights: each needs only that the member may see the board.
   - A **star** puts a board in the member's Dashboards sidebar. A board made from the library's
     New dashboard is starred at once, so that sidebar is not empty. Stars **reuse
     `DashboardFavourite`**: it is already one row per member and board, stored against the
     owning project, which keeps ADR-002's "Favourites stay per project". A second star table
     would hold the same fact twice. The org-level read of a member's stars across the projects
     they read is new; template stars are not listed there.
   - **Add existing** lists a board in one area's sidebar (every area, by Revisions R6) for that
     member. **Remove from <area>** takes a board out of it for that member, until they add it
     back. A member's area is: boards homed there that they may see (ADR-002), less their
     removals, plus their additions they may still see. These are new per-member facts, keyed by
     member, organisation and product, like `DashboardSidebarOrder`; the build commit decides
     between extending that table and a new one. Either is an expand-only migration.
3. **Boards keep their own address; the chrome comes from where the member came from.**
   (Reversed: the chrome is in the address.) No
   product-prefixed board routes are added (ADR-002 decision 4 holds); the mock's
   `/coding-agents/dashboards/...` addresses are not built. A board opened from a sidebar, or
   made from its "+", draws that sidebar's product chrome; from All dashboards or the Dashboards
   sidebar it draws the Dashboards chrome. Where the member came from travels with the
   navigation, not in the address. A board opened by its address alone (a link, a new tab) draws
   its home product's chrome, as before.
4. **The sidebar menu keeps only "Remove from <area>"; Add existing has no star column.**
   (Revised: Add existing is in every area.) The
   design's "Shows in…" (tick every product whose sidebar lists a board) is not built: per member
   it repeats Add existing and Remove from <area>, and shared it would be an organisation-curated
   list (rejected below). The star belongs to the Dashboards sidebar only; a star column inside
   "Add to Coding agents" would read as adding to Coding agents.
5. **Data from is one setting of the board.** (Revised: it is the outer limit; no security
   review.) An editor picks the board's source (a project, the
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
decision 4: an address would change on a move and old links would break. Reversed by Revisions
R4: an area address names where the member placed a board, not its home, so it survives a move,
and `/dashboards/<id>`, the Dashboards area's address, never changes.

**A new star table per member and organisation.** Rejected: `DashboardFavourite` already holds
one star per member and board.

## Revisions (9 Dec 2026)

The product owner answered the open questions on 9 Dec 2026. These win over the decisions above.

- **R1. Saved line in Gateway and Governance.** The New dashboard dialog reads "Saved in
  <product>, reading all data you can read. You stay here."
- **R2. Langy on Create.** A new board's Langy chat opens the Langy panel if it is closed.
- **R3. Order of starred boards.** In any area's sidebar, a member's starred boards list oldest
  star first, and the member can drag to reorder them, for themselves only.
- **R4. The chrome is in the address.** `/dashboards/<id>` is the Dashboards area's address and
  draws the Dashboards chrome; a board opened from the Dashboards sidebar or All dashboards stays
  there. Every other area has `/<area>/dashboards/<id>` (`coding-agents`, `gateway`,
  `governance`; for LLM Ops, `/<project>/dashboards/<id>`), which draws that area's chrome through
  reload, a new tab and a shared link. No address draws a board's home product chrome any more.
  An area address for an area the member may not open falls back to `/dashboards/<id>`. This
  reverses decision 3 and the rejection of product-prefixed routes.
- **R5. `/dashboards/new`** stays as built.
- **R6. Add existing in every area:** Dashboards, Coding agents, LLM Ops, Gateway and Governance.
  In a project, the picker lists and searches only that project's boards.
- **R7. My dashboard** can be removed from a member's sidebar like any other board. It still
  cannot be deleted, and removing it does not make a new one.
- **R8. One placement.** "Move to product…" becomes "Star on…": Dashboards, Coding agents,
  Governance, Gateway and each non-personal project. Amended by R11: library rows keep "Move to
  product…" beside "Star on…", and "Star on…" lists only the board's own project, the project in
  view and any project the member starred it on. Starring a board on an area puts it in that
  area's sidebar for that member only; Add existing stars, and Remove from <area> un-stars there.
  Dashboards stars are the Dashboards area's placements. A board's home is now set at Create and
  no menu changes it (amended by R11); it still decides which area's sidebar lists the board by
  default.
  Storage is an open choice for the build: keep `DashboardFavourite` for Dashboards stars beside
  `DashboardSidebarPlacement` (user, organisation, area, board; added or removed), or fold stars
  into placements with a migration of existing favourites. Either is expand-only.
- **R9. Data from is the outer limit.** Each widget can narrow inside it and never reads past it.
  If narrowing proves too hard, the fallback is that a widget naming data outside Data from shows
  an error.
- **R10. Gateway needs no security review on a board.** A member who may see Gateway may use it
  on a board; "Gateway traffic" and "All your data" no longer wait on ADR-002 decision 11's review,
  and the `@security` tags are dropped.
- **R11. Move is back on the library row, and Star on is short (15 Dec 2026,
  langwatch/tasks#1440).** Members could no longer change a board's home, and "Star on…" listed
  every project in the organization. The library row offers "Move to product…" again beside
  "Star on…", over the `boards.move` procedure R8 kept; this amends R8's "no menu changes it". A
  sidebar row offers "Star on…" and no "Move to product…". "Star on…" lists the products, then
  only the board's own project, the project in view and any project the member already starred it
  on, so it can be unticked; personal projects are still never offered. A project unticked there
  stays listed, unticked, until the "Star on…" submenu closes, alone or with the "⋮" menu, or until
  the member can no longer open that project, and is not listed the next time that submenu opens.

- **R12. A shared board stored in a personal project keeps its data (24 Dec 2026).** An
  Organization board homed in LLM Ops or Coding agents, stored in the reader's own personal
  project with no Data from picked, reads that project wherever it is opened, and its header says
  so. Any other reader, overseer access included, reads the project in view, or with none in view
  the project the server opens the board in. The server marks the project as the reader's own, so
  the first read is already in the right project. To a reader who may read a colleague's personal
  project it marks it as somebody else's. To one who may not, it names no project and does not say
  why, so a Coding agents board stored in any project they may not read reads the project in view.
  A Coding agents board stored in a shared project the reader may read keeps reading that project
  at `/dashboards/<id>`; at a project's own address (`/<project>/dashboards/<id>`) it reads the
  project in the address. Deriving the owner from the browser's scope graph was rejected because the
  first read would wait for it; storing a Data from on such boards was rejected because it would
  change what colleagues read.

### Storage chosen for R8 (build, 9 Dec 2026)

One model, two tables. `boards.sidebarPlacements` answers every sidebar of the member at once, and
`addToSidebar` / `removeFromSidebar` take a sidebar: `dashboards`, `me`, `gateway`, `governance`,
or `llm-ops` with the project. Behind it, a Dashboards placement is the board's
`DashboardFavourite` row under its owning project; every product's placement is a
`DashboardSidebarPlacement` row. An LLM Ops placement is per project and stores its sidebar as
`llm-ops:<projectId>` in the text column `homeProduct`, so no new column or migration is needed.

Stars were not folded into `DashboardSidebarPlacement` because the fold buys nothing the model
does not already give, and costs a backfill: `DashboardFavourite` rows carry a project, not an
organization, so copying them needs a data step across a project-to-organization join, a dual
write until it lands, and a second reader for the pre-v4 LLM Ops pins and template stars, which
still read `DashboardFavourite`. Keeping stars where they are is expand-only with no data step.
Placements read oldest first (`updatedAt`, so a re-star goes last); stars read oldest first
(`createdAt`). The member's drag order is `DashboardSidebarOrder`, keyed `dashboards` for the
Dashboards sidebar.

### Data from as built (build, 9 Dec 2026)

Decision 5 is stored on the board: `DashboardsV2.dataFrom`, a nullable JSON column (expand-only)
holding `{ kind: "project", projectId }`, `{ kind: "coding-agents", userId }`, `{ kind: "gateway" }`
or `{ kind: "governance" }`. Null is a board whose Data from was never picked; it reads exactly
as before, and a Coding agents board stored in the reader's own personal project is named,
ticked and warned on as "Your coding agents", wherever it is opened.
`boards.setDataFrom` is an edit (`analytics:update` in the owning project) and changes
nothing else; `boards.dataFromSources` names what the member may pick. The server refuses
another member's coding agents, a project the member does not read (personal projects are never
offered), an aggregate project, and Gateway or Governance without `virtualKeys:view` or
`governance:view` in the organization, with `dashboard_data_from_refused`.

An aggregate (ADR-177) holds no data of its own, so it cannot be a Data from. It is not
offered, and the server refuses it by one rule wherever a Data from is written:
`boards.setDataFrom`, and `boards.createAtScope`, which stores a new board's in the one write that
makes it, under the same `analytics:update`. A board stored on one before that runs nothing and
says so: `boards.getAll` names the aggregate (`dataFromAggregateName`) to a reader who reads it, and
nothing of its members. It offers no widget to add or edit until another source is picked. Reading
the members' data instead is a separate decision (langwatch/tasks#1459).

R9 takes the narrowing path: a widget naming no projects reads the whole Data from, a widget
naming projects inside it reads those alone, and one naming any outside it runs nothing and its
card says so. Gateway traffic is not a set of projects, so a widget naming any reads past it.
Until the governance-project read of ADR-002 decision 11 is built, "Gateway traffic" and
"Governance" read the member's own projects, named one by one as "All your data" names them
below. Coding agents read the member's own personal project; a reader who is not the source's
member runs nothing and is offered a copy.

A duplicate keeps its source's Data from, read when it is made. Another member's coding agents
become the copier's own; the copy's widgets then name no projects, so each reads all of it. Who sees
a copy is ADR-002 decision 13. A source never picked stays unpicked where the copy is stored in the
project the source is shown in. Stored in another, the copy's Data from is that shown project, or
the copier's own coding agents where it is their personal project. Where a widget names another
project, which that Data from would refuse, the copy stays unpicked and its widgets naming none name
the shown project. Gateway and Governance boards stay unpicked. A source the server refuses the
copier fails the duplicate before any board is made. Whatever a board says, the query layer
decides who reads a member's personal project (ADR-272).

### "All your data" as built (build, 9 Dec 2026)

Stored as `{ kind: "all" }`, with no member in it, and open to every editor to pick. Each reader's
browser names its runs' projects one by one: the projects `boards.dataFromSources` offers that
reader (live, not personal or aggregate, `analytics:view`) and that reader's own personal project.
No board ever sends `"all"`: "Gateway traffic", "Governance" and a Gateway or Governance board that
never picked a Data from name the same list. A widget narrows inside that list (R9), except under
"Gateway traffic". Opening such a board reads the sources and the scope graph once; either
failing runs nothing and offers Retry. More than 100 projects is the query layer's own refusal on
the card. Until the governance-project Gateway read is built, "All your data" reads no Gateway
traces and nothing for Governance beyond the projects; sharing it never warns.
