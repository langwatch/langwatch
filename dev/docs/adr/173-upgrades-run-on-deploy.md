# ADR-173: Upgrades run on deploy, and the serving roster says when old writers are gone

> **Floor withdrawn (Alex, 2026-10-11).** There is no upgrade floor and no LTS. An install
> of any version upgrades to the latest image and the worker rolls through every step; every
> step, alias and upcast is kept. A drop or contract waits for `needsOldWritersGone`. The
> floor text below is history.

**Date:** 2026-10-06

**Status:** Proposed

## Context

Cloud ships by gradual release, not by version (Alex, 2026-10-06, night, third,
`.claude/coordinator/rulings-2026-10-05.md`). Every merge to main publishes a
`git-<sha>` image that the private deploy pins (`.github/workflows/publish-docker-ecr.yml:4-9,94`).
There is no release number to order those images by, and during a rollout the
build being replaced keeps serving beside the new one for as long as the rollout
takes. A rollback puts the older build back on the newer schema.

ADR-155 already makes every migration safe for the image still serving: expand
first, contract only one full release later. Two questions it leaves open are the
ones a deploy without an operator has to answer by itself:

1. **Who runs the upgrade, and when.** The chart's pre-roll Job runs the migration
   tasks from the new image before any Deployment rolls, pre-upgrade only, never
   pre-rollback, one attempt (`charts/langwatch/templates/app/migrate-pre-roll-job.yaml:29-36,63-75`).
   Whether cloud's private deploy uses that Job is not known from this repository.
2. **When every old writer has stopped.** A background or tenant step that needs
   the old build gone (a backfill the old build would undo, a dual write it would
   miss) asks an operator today: `assertSystemMigrationLegacyWritersDrained` takes
   a `minimumWriterGeneration` typed by hand (`modules/ops/contract/src/ops-system-migration.ts:42-47`).
   On cloud nobody is there to type it.

The design is `dev/docs/plans/migrations-rethink-2026-10-06.md` with the deltas of
`dev/docs/plans/migrations-blitz-2026-10-06.md` section 4. This record adopts D1,
D2 and D8 of that plan.

## Decision

**Upgrades run on deploy with no operator. One model serves cloud and
self-hosted. Whether old writers are gone is computed from the serving roster, never typed.**

### 1. The deploy runs `upgrade` before anything rolls

The deploy runs `pnpm task upgrade` from the new image, to completion, before any
Deployment rolls, and never on a rollback. A failed run fails the deploy: no pod
has rolled, the old build keeps serving, and the expand-only blocking steps that
did apply are ones that build already tolerates. New pods refuse to serve until
every blocking step their image declares is `done` or `not-needed` (the serving
gate). Background steps run on the worker and need no deploy step. The contract
the private deploy must meet is `dev/docs/runbooks/upgrade-on-deploy.md`.

Amended 2026-10-11 (Alex, slice 2): the worker runs the upgrade in its own process, over its
installed modules booted in the tasks role, and `pnpm task upgrade` is a run-once worker that
starts it to run the upgrade once and exits 0, 1 or 3. The deploy's Job runs that command as before.

### 2. One model, keyed by step id (D1)

A step is identified by its id, never reused. What ran is the ledger, keyed by
step id (and by target for ClickHouse). Releases are manifests that group ids;
the steps not yet in a release form one virtual release, which is all a cloud
deploy ever is. Version enters only where a version exists: self-hosted stepping
across several releases, and the refusal below the LTS floor.

**Why cloud needs no version.** The safety predicate, that nothing an older
supported build reads is removed, is checked in CI against the declared floor
when the PR is written. So the deploy-time question is only "which ids are not in
the ledger yet", which is version-free. The two runtime questions that do depend on
what is running are "is this process current", answered by the image's own list
of declared steps, and "has every old writer stopped", answered by the serving roster.
Neither orders builds, so a `git-<sha>` image needs no number and nothing in the
mechanism branches on cloud.

**Where the ledger lives** (round 21). The ledger, the runner lease and the serving roster sit in
their own Postgres schema beside the installation's, `<installation schema>_upgrade_ledger`
(`public_upgrade_ledger` for a default install), so one installation schema keeps one ledger.
`upgrade` creates that schema and its tables first on every database, then takes its lease there;
Prisma's first deploy runs under the lease like any other step, because Prisma's own schema holds
no ledger table and its P3005 refusal of a non-empty, unrecorded schema never fires. A ledger an
earlier build kept in the installation's schema is copied in once, and the old tables stay.

### 3. The serving roster (D2)

Each serving process (api, worker) writes one row to the runner-owned
`_langwatch_serving_roster` table when it starts: process id, role, image
(release or `git-<sha>`), release (none on cloud), and the ids of the steps its
image declares. It refreshes the row on an interval and deletes it on a graceful
stop. A process that gives up on a drain still writing leaves the row to lapse in two
minutes instead. A row not refreshed within the stale bound is dead. The database clock
stamps and judges every row, so skew between pods never enters the answer.

**Old writers are gone for step S when every live row declares S.** No live row at
all also answers yes. A rollback to an image that does not declare S writes a row
without S, so the answer turns back to no, and a step waiting on it waits again.
The row carries no tenant data.

The operator assertion stays, as an override for a process that cannot report.
`packages/upgrade/src/serving-roster` implements the predicate; the serving gate records
its roster entry at boot.

### 4. Contract steps wait for the LTS floor on cloud too (D8)

There is one tree and one window. A destructive step is allowed only if what it
removes is unread from the floor up (rethink 6.12), and cloud waits for the same
floor as self-hosted. There is no cloud-only early contract, so a cloud rollback
always lands within the window.

### 5. Rulings since the proposal (Alex, 2026-10-06, rounds 8 to 17)

Source: `.claude/coordinator/rulings-2026-10-06-rounds.md`. Each line is Alex's answer.

- **Kept as built** (round 11): one ledger keyed by step id and target (D1); the runner-owned
  serving roster table, with `minimumWriterGeneration` as an override (D2); the child table
  `_langwatch_upgrade_target` for per-target status (D4); the `withUpgradeGate` preamble step in
  `packages/process` for api and worker, which also writes its roster entry (D5).
- **Guards and gates** (round 12): the migration guard refuses lock-heavy shapes and sessions set
  `lock_timeout` (D6); all four CI gates stay (D7); contract steps wait for the floor on cloud too
  (D8); manifests and the floor live in `packages/upgrade/releases/` (D9).
- **Floor** (round 13): the first LTS floor is the newest release at merge (D10); collisions are
  handled by keys and the migration-order check, with no checksum file (D11); a serving process
  refuses to start below the ledger's floor, and level-triggered background steps re-run after a
  rollback and re-upgrade (Q-U5).
- **Who runs** (round 14): the framework runs; ops reads and requests (Q-U8, UP-3; the record's §7
  is amended). `imageSteps` is exported from the `@langwatch/upgrade` package root. Every step
  carries a required one-line description (Q-U11). Every ClickHouse target runs, then a failed
  target fails the release (S4-TARGETS).
- **Declaring steps** (round 15): a checkpoint is `{ resumeFrom, save({ report }) }`; upcasts are
  declared with `.withUpcasts` on the owning pipeline and recorded as their own `event-upcast` kind;
  step checks stay as built.
- **Upcasts** (round 16): ids read `upcast:<pipeline>:<stored type>` (UP-2); the rewrite copies and
  deletes originals at the floor (UP-4); a lint names drains older than one release (UP-5); a fresh
  install plans upcast steps by their mode.
- **The Upgrades surface** (rounds 8, 10, 13 and 17): six `OpsApi` reads (status, releases, steps,
  step, runs, run) over an ops service on the upgrade reader (U2-API), renamed to `ops.upgrade.*`
  with no aliases, a wire difference accepted (Q-U9); the runner raises a read hint the api relays,
  and the page refreshes on it without polling (U2-LIVE); platform operators only, no organisation
  surface (Q-U10). An empty ledger is an eighth state, "never upgraded" (U1-a); a run with no finish
  time reads Upgrading until the lease table lands (U1-b); the reader refuses with `HandledError`,
  `packages/upgrade` taking that dependency (U1-c); a refused upgrade is a failed run with
  `report.refused` (S3-REFUSED-RUN).
- **The run itself** (round 9): phases are written into the run report in a fixed shape the reader
  parses, with no new table (U2-PHASES); a serving process never stops serving over its own roster
  writes (the stale bound is 10 min; amended 2026-10-09); a rollback is detected from the serving roster, an
  older image's live row after the last run reopening level-triggered background steps (S3-ROLLBACK).
- **Names and storage** (rounds 19 and 21): presence is renamed the serving roster
  (`_langwatch_serving_roster`, `ServingRoster*`), since presence names another product feature,
  still written through an injected repository on the database clock; the ledger moves to its own
  Postgres schema so it exists before Prisma's first deploy (S3-BOOTSTRAP).
- **Fleet and alerts** (round 10): cloud regions send the same usage report as self-hosted installs,
  so one fleet page shows both (Q-U6); a failed or held upgrade emails platform operators and shows
  the operator banner, with Slack only where ops' notifier is configured (Q-U7).

### 6. Amendment 2026-10-08: writers before the roster (Round 47 E2)

Images before the roster (`origin/main`, 3.20.1) write no row, so on the first deploy "every live
row declares S" holds while they still serve, and a rollback to one is invisible (plan 2026-10-08
F-6). The operator override of §3 is wired into `oldWritersGoneFor` (Alex, 2026-10-08, round 47):

- **When it holds.** After the latest opening, an unseen old writer counts as present. An opening
  is a seed run that inferred steps from an existing installation, or a recorded rollback to an
  image before the roster. A fresh installation has none and never waits.
- **What releases it.** The assertion recorded after that opening, or a grace counted from the
  first succeeded upgrade run that finished after it (the opening itself when none has), judged
  by the database clock. Both live in the ledger schema, in the runner-owned
  `_langwatch_serving_roster_override` table.
- **Who records it.** `pnpm task upgrade old-writers-gone` asserts and `pnpm task upgrade
pre-roster-rollback` records a rollback and reopens done background steps. Both stay reads and
  writes of the tasks app, not runs; only a run starts the worker (2026-10-11). The cloud deploy
  asserts after its rollout; the chart's post-upgrade hook does so once the rollout has finished,
  opt-in because it needs RBAC and its own ServiceAccount token; docker compose recreates the app
  and workers independently and relies on the grace. Ops' `assertSystemMigrationLegacyWritersDrained`
  is the operator's spelling of the same override; carrying it to this record changes the
  `OpsApi` contract (it is keyed by tenant migration today) and is held for a ruling.

The pure rule is `preRosterWriters` in `packages/upgrade/src/serving-roster/pre-roster.ts`;
scenarios in `specs/upgrade/cloud-automatic.feature` and `specs/upgrade/upgrade-command.feature`.

### 7. The Upgrades surface shows only what an install can know (Alex, 2026-10-10, UPGRADE-UI-2)

An install knows its own image and ledger; it cannot know what a later release holds until that
image runs. So:

- **No pre-upgrade preview page.** It could only describe the running image. A newer release is
  named only from cloud's usage-report reply (`latest_release`, U8-Q-U3), with a release-notes link,
  and hidden when usage reporting is off or the install is air-gapped. No new outbound call.
- **Layout.** Tabs Overview, Runs, Steps, Organizations, plus Dataplanes when targets exist. The
  Overview names the running version and one state (up to date, upgrading with "n of m", needs
  attention with Retry, refused with its message) and the operator steps of this version. A run
  opens as a drawer from Runs (Phases, Steps, Log); no back buttons, no command hints.
- **Names.** A build that is not a release reads "Development build" with
  `<newest contained release>+<short commit>`, never "unreleased". History imported from before
  upgrade tracking reads "3.18.1 and earlier"; the seed run is "Imported history", raw JSON only
  behind a details toggle.
- **Organizations, not tenants.** Tenant steps are called organisations on every deployment. Run a
  pass, run for an organisation and roll back show everywhere; enrolment is cloud only, since a
  self-hosted pass already admits every organisation.
- **Action needed, not a Done button.** Most upgrades need nothing from anyone. When an operator
  step of the running version is unfinished, Home shows an "Action needed for updates" bar inside
  its card, in the slot pending join requests use, to whoever holds `ops:view`.

### 8. Amendment 2026-10-11: nothing is deleted automatically

2026-10-11: nothing is deleted automatically; a drop is an operator step confirmed in Ops once
safe; every step runs after old writers are gone (Alex). The upgrade no longer runs background
steps inline before a contract (which ran them while old pods could still serve): it runs schema
and blocking steps only, registers operator steps pending and never runs them. The migration-safety
guards refuse a new `DROP TABLE` or `DROP COLUMN` in a Prisma folder or goose file above the newest
`langwatch@v*` tag; released history keeps its drops. Specs: `packages/upgrade/specs/contract-order.feature`,
`specs/ops/migration-safety.feature`.

### 9. Amendment 2026-10-11: jobs start once the blocking part is done

2026-10-11 (Alex, T0-F11): the worker takes jobs as soon as the schema and the blocking steps are
done; LangWatchQL setup and the system-migrations pass request finish alongside in the same run,
under its lease, and a failure among them is logged and recorded on the run without holding jobs.
Amended 2026-10-13 (Alex): the run-once `pnpm task upgrade` sends no pass request; a serving
worker's run does. The tenant-steps re-drive wakes every minute: it runs a pass while the last pass
left anything pending, and hourly once nothing is, so a deploy onto a current ledger no longer
waits an hour. Held or parked tenants that need an operator are not pending. Specs:
`specs/upgrade/in-app-upgrade.feature`, `specs/migration/system-migrations-runner.feature`.

## Alternatives considered

- **Number cloud builds** (a build counter beside the `git-<sha>`). Ordering builds
  answers neither runtime question better than the declared step list does, and a
  revert deploy would order the wrong way.
- **Ask the orchestrator which images run.** It ties `upgrade` to Kubernetes, has
  no answer on `docker compose`, and knows images, not the steps each declares.
- **Keep the operator assertion on cloud.** Nobody is there to type the generation,
  and a typo releases a step while an old writer still serves.
- **The grace alone for writers before the roster** (E2 (b)). Nothing to wire, but a slow rollout
  outlasts any fixed bound and releases a step while an old pod still writes.
- **Accept the gap** (E2 (c)). Rows an old pod writes stay unreconciled until the next upgrade:
  hours on cloud, months on self-hosted.
- **Contract early on cloud.** Saves up to one LTS cycle of dead schema but makes a
  cloud rollback able to land below its own schema, and splits the window in two.

## Consequences

- A deploy is one `upgrade` run then a rollout; a failed run is a failed deploy
  with nothing rolled. No page drives cloud; the region's upgrades page reads.
- A crashed process looks live until its row is stale, so "old writers gone" is
  late by at most the stale bound. A graceful stop clears its row at once.
- A process whose refresh keeps failing drops out of the serving roster while still
  serving, and could release a step early. Ruled 2026-10-09 (Alex): it keeps serving.
  A database blip must not become fleet-wide 503s, so the stale bound is generous (10 min)
  and the earlier round 9 behaviour (stop serving past 60 s) is withdrawn.
- Each process start adds one row and each interval one write. Dead rows stay
  until pruned; they never count as live.
- Dead columns live up to one LTS cycle on cloud (D8).
- Tenant pacing stays on enrolment (rethink 6.8): a deploy never paces tenants.

## Links

- `dev/docs/adr/155-migrations-are-never-breaking.md` (the window this extends)
- `dev/docs/plans/migrations-blitz-2026-10-06.md` sections 3.1, 3.3 and 4
- `dev/docs/plans/migrations-rethink-2026-10-06.md`
- `dev/docs/runbooks/upgrade-on-deploy.md`
- `specs/upgrade/cloud-automatic.feature`
