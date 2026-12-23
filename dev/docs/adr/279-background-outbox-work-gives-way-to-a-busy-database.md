# ADR-279: Background outbox work gives way to a busy database

**Date:** 2026-12-23

**Status:** Accepted

> One line: each worker process times a trivial **probe** query against Postgres and bounds how many **outbox intents** it runs at once: the bound halves while the probe is slow, pauses at nothing, and grows by one per calm reading.

## Context

- The api and the worker share one Postgres. Background work runs through the process-manager outbox: `ProcessOutboxWorker` leases a batch and `OutboxDispatcherService` runs handlers at a fixed concurrency per process manager (`packages/eventing/src/process-manager/outbox/`).
- Nothing bounds how much database time that work takes. When a handler's reads turn expensive, the database saturates and the requests people are waiting on time out, although none of them did anything wrong.
- Worker processes scale out, so a bound stated per process is multiplied by however many run.
- The repo already bounds load in three ways: a fixed share (`ClickHouseStatementAdmission`, `packages/clickhouse-client/src/managed-client.ts:247`; the LWQL reader role's `CONNECTION LIMIT`, `modules/analytics/process/src/features/provisioning/services/langwatch-ql-postgres-mapping.service.ts:484`; the pool size a database URL asks for, `packages/prisma-client/src/driver-adapter.ts:71-91`), a bound that follows a measured signal (`AdaptiveSlots`, `packages/group-queue/src/adaptiveSlots.ts:45`), and a refusal that spends no delivery attempt (`packages/eventing/src/process-manager/outbox/capacityWait.ts`).

## Candidates

Three were built as prototypes and run on one small local rig: a single-CPU Postgres, several worker processes draining a backlog of CPU-heavy reads, and a steady stream of small request-shaped reads with a deadline. The numbers are relative, from one machine; only their order is used here.

| candidate                               | what it is                                               | result on the rig                                                             |
| --------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A. Static cap                           | a small worker pool and a statement timeout, no feedback | requests held at three worker processes and failed at six                     |
| B. Gate on probe latency                | the bound follows how long a trivial query takes         | requests held at three and at six                                             |
| C. Gate on the count of active sessions | the same bound, following `pg_stat_activity`             | did not throttle in time at either size, and needs a view some hosts restrict |

An independent model, which had designed none of them, judged the comparison and picked B with the guards below. It also named what the rig cannot show; those are under Known limits.

## Decision

1. **One gate per worker process, shared by every outbox** (`DatabasePressureGate`, `packages/eventing/src/process-manager/outbox/databasePressureGate.ts`). `ProcessRuntime` builds it and hands it to each outbox's worker and dispatcher. A role that runs no process manager gets none.
2. **The signal is a probe.** `ProcessStore.probe()` runs `SELECT 1`; the gate times it, smooths it (0.7 of the old value, 0.3 of the new) and reads again about every 500 ms, with jitter so processes do not move in step. A store with no probe, the memory one, gets no gate.
3. **Busy is relative.** A reading is busy when the smoothed probe exceeds the larger of a floor (10 ms) and three times the quietest probe of the last five minutes. A slow link raises every probe alike and so never reads as busy.
4. **Halve, pause, grow by one.** A busy reading halves the bound; at one it pauses background work. A calm reading grows the bound by one, up to a ceiling (32). The bound starts at one. A probe that fails reads as busy.
5. **Never starve silently.** While paused, one intent runs alone every 30 seconds. Pausing and resuming are each logged once, and three metrics say what the gate is doing: `es_process_outbox_pressure_limit`, `es_process_outbox_pressure_paused_seconds_total` and `es_process_outbox_pressure_held_total`.
6. **A held message spends nothing.** A drain leases only what the gate grants it, and the grant is held against the bound until that drain settles, so outboxes sharing the gate never lease past it between them. A message leased before the bound fell goes back through `releaseLease`, which hands back the attempt, as a batch tail out of lease budget already does. A held outbox keeps polling at its base interval.
7. **Three modes, one setting.** `OUTBOX_DATABASE_PRESSURE_GATE` is `enforce`, `observe` (measure, log and count, admit everything) or `off`; `OUTBOX_DATABASE_PRESSURE_FLOOR_MS` moves the floor. Both are leaves of the stores config (`packages/process-stores/src/config-owner.ts`) and reach the runtime through `EventingConfig`. The default is one constant, `DEFAULT_DATABASE_PRESSURE_MODE`.
8. **A statement timeout is opt-in.** A database URL may carry `statement_timeout` in milliseconds, beside `connection_limit` and `pool_timeout`. It has no default: it is a backstop an operator states for a role, not the mechanism.

## Constants

| name                                  | value      | purpose                                                  |
| ------------------------------------- | ---------- | -------------------------------------------------------- |
| `DEFAULT_DATABASE_PRESSURE_FLOOR_MS`  | 10 ms      | below this a probe never reads as busy                   |
| `BUSY_OVER_QUIETEST`                  | 3          | busy is this many times the quietest probe of the window |
| `QUIETEST_WINDOW_MS`                  | 5 minutes  | how far back the quietest probe is looked for            |
| `READING_INTERVAL_MS`                 | 500 ms     | between readings, scaled into 0.75 to 1.25 by jitter     |
| `DEFAULT_DATABASE_PRESSURE_MAX_LIMIT` | 32         | the most intents one process runs at once when calm      |
| `MAX_PAUSE_MS`                        | 30 seconds | the longest background work waits before one intent runs |

The floor and the smoothing were the values measured on the rig. The ceiling, the window and the maximum pause were not measured; they are chosen to be loose and are the first things to revisit with production readings.

## Invariants

| invariant                                         | how                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A held message spends no delivery attempt         | `releaseLease` hands the attempt back; dispatcher unit test and the Postgres integration test |
| Background work never stops for good              | one intent per maximum pause; gate unit test                                                  |
| With the gate off nothing changes                 | no gate is built; an ungated drain leases in the same tick as before; runtime unit test       |
| The gate asks nothing of the database but a probe | `SELECT 1`, no catalogue view, no extra permission                                            |

## Gates

| path                              | reversible?            | blast radius                        | gate                                                                                                             |
| --------------------------------- | ---------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| gate, worker and dispatcher       | yes (`off` by one env) | large: every process-manager outbox | unit tests per scenario in `packages/eventing/specs/outbox-database-pressure.feature`; Postgres integration test |
| the default mode                  | yes (one constant)     | large                               | a longer run on the rig with a tight request deadline shows a stable tail before `enforce` stays the default     |
| `statement_timeout` URL parameter | yes (unset)            | small: only a URL that states it    | unit test on the pool config                                                                                     |
| config leaves                     | yes                    | small                               | config unit test: default, stated, blank, unknown mode refused, producer role gets none                          |

## Known limits

- The probe runs on the worker's own pool. A worker that fills its pool slows its own probe, so the gate also keeps that pool from saturating. A dedicated probe connection would separate the two signals and is not built.
- The rig has one database CPU and runs every worker in one Node process, so event-loop lag can colour the probe time. The request deadline on the rig was generous; a tight one would count slow answers as failures that the comparison counted as served.
- A bound per process still multiplies by processes. The gate reacts to the database, so the sum settles, but the floor of one trickled intent per process per pause does not.
- The quietest probe is taken from a window. An overload longer than the window raises it, and the gate then reads the new level as calm.
- The gate bounds outbox intents only. Queue jobs, projections and subscribers reach Postgres without it.

## Rejected alternatives

- A static cap alone (candidate A): correct at one fleet size and wrong at the next, because the load that matters is the sum over processes.
- The active-session count (candidate C): slower to react on the rig, tied to the CPU count of the database, and dependent on what `pg_stat_activity` shows the role.
- A gate in each handler: every new handler would have to remember it. The outbox is the one place all of them pass.
- A fleet-wide bound in Redis: exact, but a new coordination path whose failure would stop background work; the probe needs nothing but the database it protects.

## Consequences

- Positive: an expensive background read slows background work first, and the requests people wait on keep being served.
- Negative: background work is slower to start after boot (the bound starts at one) and can pause while the database is busy for another reason; a backlog then drains later.
- Neutral: operators get two settings and three metrics; a deployment that wants today's behaviour sets `OUTBOX_DATABASE_PRESSURE_GATE=off`.

## Open questions

- A dedicated connection for the probe. Owner: eventing.
- Whether queue jobs that write to Postgres should ask the same gate. Owner: eventing.

## Revisions

- v1, 2026-12-23: forks decided by precedent (paths above); three candidates compared on a local rig and judged by an independent model, whose guards are decisions 3 to 5 and 7. Issue langwatch/tasks#1473.
