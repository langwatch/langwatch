# ADR-279: Background outbox work gives way to a busy database

**Date:** 2026-12-23

**Status:** Accepted

> One line: each worker process times a trivial **probe** query against Postgres, on a connection of its own, and bounds how many **outbox intents** it runs at once: the bound halves while the probe is slow, pauses at nothing, and grows by one per calm reading. It ships in `observe`, which measures and holds nothing back; `enforce` is an operator's choice.

## Context

- The api and the worker share one Postgres. Background work runs through the process-manager outbox: `ProcessOutboxWorker` leases a batch and `OutboxDispatcherService` runs handlers at a fixed concurrency per process manager (`packages/eventing/src/process-manager/outbox/`).
- Nothing bounds how much database time that work takes. When a handler's reads turn expensive, the database saturates and the requests people are waiting on time out, although none of them did anything wrong.
- Worker processes scale out, so a bound stated per process is multiplied by however many run.
- The repo already bounds load in three ways: a fixed share (`ClickHouseStatementAdmission`, `packages/clickhouse-client/src/managed-client.ts:247`; the LWQL reader role's `CONNECTION LIMIT`, `modules/analytics/process/src/features/provisioning/services/langwatch-ql-postgres-mapping.service.ts:484`; the pool size a database URL asks for, `packages/prisma-client/src/driver-adapter.ts:71-91`), a bound that follows a measured signal (`AdaptiveSlots`, `packages/group-queue/src/adaptiveSlots.ts:45`), and a refusal that spends no delivery attempt (`packages/eventing/src/process-manager/outbox/capacityWait.ts`).

## Candidates

Three were built as prototypes and run on one small local rig: a single-CPU Postgres, several worker processes draining a backlog of CPU-heavy reads, and a steady stream of small request-shaped reads with a deadline. The request deadline in this comparison was lenient. The results come from one machine; only their order is used here.

| candidate                               | what it is                                               | result on the rig                                                             |
| --------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A. Static cap                           | a small worker pool and a statement timeout, no feedback | requests held at three worker processes and failed at six                     |
| B. Gate on probe latency                | the bound follows how long a trivial query takes         | requests held at three and at six                                             |
| C. Gate on the count of active sessions | the same bound, following `pg_stat_activity`             | did not throttle in time at either size, and needs a view some hosts restrict |

An independent model, which had designed none of them, judged the comparison and picked B with the guards below. It also named what the rig cannot show; those are under Known limits.

Longer runs with a strict request deadline then showed two faults in the first build of B, and decisions 2 and 3 answer them. A probe on the worker's shared pool rides a session that has just run a statement, which the database schedules ahead of the waiting work, so it read a saturated database as calm: worker processes disagreed, and the ones running work kept growing their bound. And a 10 ms floor did not notice one or two busy background statements, which on a small database is already enough to slow every request.

### What the gate held, and what it did not

Measured on the shipped code in `enforce`, on the same rig with three worker processes:

- **Lenient 15-second request deadline.** Three runs failed 0%, 0% and about a quarter of the requests, against 58 to 68% with the gate off. In the run that failed a quarter, no worker process ever paused.
- **Strict two-second deadline.** 39 to 67% of the requests failed, against about 91% with the gate off. The probe often reads a saturated database as calm, and the bound then keeps growing.

An earlier result, no failed requests at three and at six worker processes under the lenient deadline, came from the prototype. The shipped code did not repeat it.

A bound that depends on such a signal cannot be promised to every deployment, and one that pauses background work wrongly has a cost of its own. So the gate ships in `observe`, and enforcing it is the operator's choice until a stronger signal exists.

## Decision

1. **One gate per worker process, shared by every outbox** (`DatabasePressureGate`, `packages/eventing/src/process-manager/outbox/databasePressureGate.ts`). `ProcessRuntime` builds it and hands it to each outbox's worker and dispatcher. A role that runs no process manager gets none.
2. **The signal is a probe on a connection of its own.** The probe runs `SELECT 1`; the gate times it, and its reading is an exponentially weighted average that keeps 0.7 of the last reading and takes 0.3 of the new probe. It reads again about every 500 ms, with jitter so processes do not move in step. The stores composition opens one extra single-connection client for it at the first reading and closes it with the runtime, also when the runtime's own close fails (`outboxGateProbe`, `packages/process-stores/src/eventing-members.ts`), so the probe waits its turn like a request does. Where no such connection is supplied the gate falls back to `ProcessStore.probe()`; a store with no probe, the memory one, gets no gate. The gate keeps one probe in flight at most: while one is unanswered past its deadline, readings are busy and start no other, so the fallback never holds more than one slot of the shared pool.
3. **Busy is relative.** A reading is busy when it exceeds the larger of a floor (2 ms) and three times the quietest probe of the last hour. A slow link raises every probe alike and so never reads as busy. One slow probe is enough to tighten the bound, and it keeps tightening for as many readings as the average stays over the threshold. The first probe pays for opening its connection and is not a reading, so the bound stays at one until a calm one follows. A probe that has not answered in two seconds, or that fails, reads as busy and leaves the average as it was. The exception is a probe that may be opening its connection, the first one or one after more than five seconds idle: its failure or silence is no reading for up to ten seconds, and only then reads as busy. An answer, even one after the two-second deadline, ends that grace and earns the next, and the idle time is counted from it.
4. **Halve, pause, grow by one.** A busy reading halves the bound; at one it pauses background work. A calm reading grows the bound by one, up to a ceiling (32). The bound starts at one.
5. **Never starve silently.** Whenever the gate has had no room and no intent has started for 30 seconds, one intent may start, whatever else is still running. That holds for both ways of having no room: a pause, and a bound full of deliveries that do not settle. The wait runs from the last start, or from the slow reading that took the last room if that came later. Pausing and resuming are each logged once, in `observe` as what would have happened, and three metrics say what the gate is doing: `es_process_outbox_pressure_limit`, `es_process_outbox_pressure_paused_seconds_total` and `es_process_outbox_pressure_held_total`.
6. **A held message spends nothing, and nothing is held for a drain.** A drain leases no more than the gate has room for, but the gate keeps no grant for it: the bound is taken one intent at a time, as each starts, and given back as each settles. A drain that hangs or runs its batch slowly therefore holds only the slots of the intents it has started, and decision 5 covers the case where those fill the bound. A message leased past the bound goes back through `releaseLease`, which hands back the attempt, as a batch tail out of lease budget already does. A held outbox keeps polling at its base interval, and a drain that had a message refused by the gate leaves any request for another drain to that poll. A message handed back for want of lease budget changes no scheduling, in any mode.
7. **Three modes, one setting.** `OUTBOX_DATABASE_PRESSURE_GATE` is `observe` (the default: measure, log and count, admit everything), `enforce` or `off`; `OUTBOX_DATABASE_PRESSURE_FLOOR_MS` moves the floor. Both are leaves of the stores config (`packages/process-stores/src/config-owner.ts`) and reach the runtime through `EventingConfig`. The default is one constant, `DEFAULT_DATABASE_PRESSURE_MODE`. In `observe` the metrics estimate what `enforce` would have held, so an operator can judge it on their own database first.
8. **A statement timeout stays the operator's.** The driver already honours `statement_timeout` on a database URL. It is a backstop an operator may state for a role, not the mechanism, and this decision changes nothing about it.
9. **The runtime's own outboxes are not gated.** `ProcessRuntime.hostOutbox` hosts the re-drive of failed hand-offs. It only runs after a failure, each message is one small write, and holding it would delay work that was already accepted once. Only process-manager outboxes pass the gate.

## Constants

| name                                  | value       | purpose                                                                 |
| ------------------------------------- | ----------- | ----------------------------------------------------------------------- |
| `DEFAULT_DATABASE_PRESSURE_FLOOR_MS`  | 2 ms        | below this a probe never reads as busy                                  |
| `BUSY_OVER_QUIETEST`                  | 3           | busy is this many times the quietest probe of the window                |
| `QUIETEST_WINDOW_MS`                  | 1 hour      | how far back the quietest probe is looked for                           |
| `SMOOTHING_KEPT`                      | 0.7         | how much of the last reading the weighted average keeps                 |
| `PROBE_DEADLINE_MS`                   | 2 seconds   | a probe unanswered by then reads as busy                                |
| `COLD_PROBE_GRACE_MS`                 | 10 seconds  | how long a probe that may be opening its connection is no reading       |
| `PROBE_ANSWER_MS`                     | 1.5 seconds | how long the probe's own open connection may take to answer             |
| `PROBE_CONNECT_MS`                    | 10 seconds  | the same for a probe that may have to open the connection first         |
| `READING_INTERVAL_MS`                 | 500 ms      | between readings, scaled into 0.75 to 1.25 by jitter                    |
| `DEFAULT_DATABASE_PRESSURE_MAX_LIMIT` | 32          | the most intents one process runs at once when calm                     |
| `MAX_PAUSE_MS`                        | 30 seconds  | the longest work stands still for want of room before one intent starts |

The judge suggested a 10 ms floor; the rig showed that 10 ms let one or two busy background statements through unnoticed, so the floor is 2 ms. The ceiling, the window, the probe deadline and the maximum pause were not measured; they are chosen to be loose and are the first things to revisit with production readings.

## Invariants

| invariant                                         | how                                                                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A held message spends no delivery attempt         | `releaseLease` hands the attempt back, unless that write fails (Known limits); dispatcher unit test and the Postgres integration test |
| Background work never stops for good              | one intent per maximum pause, beside a long-running one or a full bound; gate unit tests                                              |
| A drain holds no room it does not use             | no grant is held for a drain; shared-gate unit tests with a hung handler and with backlogs                                            |
| A hung probe holds no reading                     | the two-second deadline; gate unit test                                                                                               |
| In `observe` no work is held                      | every drain gets its full batch and every intent starts; gate unit tests                                                              |
| With the gate off nothing changes                 | no gate is built; an ungated drain leases in the same tick as before; runtime unit test                                               |
| The gate asks nothing of the database but a probe | `SELECT 1` on one extra connection per worker process; no catalogue view, no extra permission                                         |

## Gates

| path                        | reversible?            | blast radius                                       | gate                                                                                                             |
| --------------------------- | ---------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| gate, worker and dispatcher | yes (`off` by one env) | large where enforced: every process-manager outbox | unit tests per scenario in `packages/eventing/specs/outbox-database-pressure.feature`; Postgres integration test |
| the default mode            | yes (one constant)     | large                                              | stays `observe` until a stronger signal holds requests, run after run, under a strict request deadline           |
| the probe's own connection  | yes (`off`)            | small: one connection per worker                   | stores unit test: opened at the first reading with one connection, none for a producer or mode off, closed after |
| config leaves               | yes                    | small                                              | config unit test: default, stated, blank, unknown mode refused, producer role gets none                          |

## Known limits

- The probe often reads a saturated database as calm, so under a strict request deadline enforcement helps in some runs and not in others.
- The probe costs one more database connection per worker process whenever the gate is on, in `observe` as in `enforce`. It is opened at the first reading. A probe that does not answer gives its connection up, after 1.5 seconds on an open one and ten where it may have to open it, and none is opened beside it until it has closed; until then every reading is busy. So a worker process holds at most two for a moment, while the old one is closing at the server and the new one opens.
- A probe taken after an idle spell may be opening its connection. If it fails or does not answer in time, the gate takes no reading for up to ten seconds, the limit the store gives a connecting probe, and only then reads the silence as busy. There is one such grace per answered probe, so a database that never answers still reads as busy. An answer that comes after the two-second deadline counts too, so a healthy database that is slow to connect does not read as busy for good. The price: where every probe comes after an idle spell and is answered late, the gate takes no reading at all, because it cannot tell a slow connection from a busy database. A drain less than five seconds after the last answer does read it.
- A given-up connection that never finishes closing, as on a network that drops packets, keeps the readings busy until the operating system gives up the socket. In `enforce` that leaves one intent per maximum pause.
- A probe on the shared pool that never settles keeps the readings busy in the same way.
- The `observe` metrics are estimates, not a replay of `enforce`: they come from what ran in `observe`, where intents `enforce` would have refused start and take up slots. The drain count of `es_process_outbox_pressure_held_total` is taken before the outbox is read, so in either mode it can rise when no message was pending.
- In `enforce` a drain that finds the last reading old waits for the next one: usually a few milliseconds. The two-second deadline is per probe, and a reading after an idle spell may await two probes in a row, so the longest wait is about four seconds. In `observe` no drain waits; the reading lands for the next one.
- A probe taken after more than five seconds without one may have paid for a new connection, so it is thrown away and a second one, taken at once, is the reading. Drains further apart than that still read the database.
- In `enforce` a drain that had a message refused by the gate waits for the next poll rather than leasing again at once.
- One slow probe tightens the bound for a few readings, and a very slow one can pause background work for several seconds before its weight wears off.
- A gate that starts while the database is already saturated has no quiet probe to compare with. It then treats what it sees as normal, as it would a slow link, until a quieter minute arrives. The floor is the only guard in that window.
- An outbox may lease a message the bound then refuses. It goes back unspent, at the cost of one lease and one release.
- When that release itself fails, the message has spent an attempt: leasing charged it and only the release gives it back. The error also ends the drain, so at a concurrency of one the rest of its batch waits for the lease to lapse, one attempt spent each. This happens in `enforce` only, and is likeliest when the database is too busy to answer the release.
- The gate does not share a full bound fairly. An outbox that finishes its intents drains again at once and takes the slot it gave back, while a refused outbox waits for its next poll. On a small bound a busy outbox can keep a quiet one waiting for as long as its backlog lasts, and the 30-second rule does not help, because intents do start. Follow-up under Open questions.
- The rig has one database CPU and runs every worker in one Node process, so event-loop lag can colour the probe time. The three candidates were compared under the lenient deadline only.
- A bound per process still multiplies by processes. The gate reacts to the database, so the sum settles, but the floor of one trickled intent per process per maximum pause does not.
- A bound full of hung deliveries leaves the other outboxes one intent per maximum pause, not their usual rate. The slots come back only as the hung deliveries settle or the process restarts.
- The quietest probe is taken from an hour's window. An overload longer than that raises it, and the gate then reads the new level as calm.
- The gate bounds process managers' outbox intents only. Queue jobs, projections, subscribers and the runtime's own hand-off outboxes reach Postgres without it.

## Rejected alternatives

- A static cap alone (candidate A): correct at one fleet size and wrong at the next, because the load that matters is the sum over processes.
- The active-session count (candidate C): slower to react on the rig, tied to the CPU count of the database, and dependent on what `pg_stat_activity` shows the role.
- A gate in each handler: every new handler would have to remember it. The outbox is the one place all of them pass.
- A fleet-wide bound in Redis: exact, but a new coordination path whose failure would stop background work; the probe needs nothing but the database it protects.

## Consequences

- Positive: every deployment can see how often its database reads as busy and what the gate would have held, with no background work held back. Where `enforce` is chosen, background work gives way first when the probe sees the pressure.
- Negative: by default nothing is held back, so an expensive background read can still slow requests. Where `enforce` is chosen, background work is slower to start after boot (the bound starts at one) and can pause while the database is busy for another reason; a backlog then drains later.
- Neutral: operators get two settings and three metrics; `OUTBOX_DATABASE_PRESSURE_GATE=off` also removes the probe and its connection.

## Open questions

- Follow-up, **a fair turn when the bound is full**: let the outbox refused longest ago go first when a slot frees. Settle it before `enforce` becomes the default. Owner: eventing.
- Follow-up, **a stronger pressure signal**: read it from the database itself or from the latency of the requests it protects, then run the strict deadline again before `enforce` becomes the default. Owner: eventing.
- Whether queue jobs that write to Postgres should ask the same gate. Owner: eventing.

## Revisions

- v9, 2026-12-24: after the review of v8. Idle time is counted from a late answer too, so a failure soon after one reads as busy and gets no grace.
- v8, 2026-12-24: after the review of v7. A probe that answers after its deadline gives the grace back, so a database that is slow to connect no longer reads as busy for good; decision 3 states the grace and the constants list it.
- v7, 2026-12-24: a probe that may be opening its connection gets a ten-second grace before its silence reads as busy, to match the store's limit for a connecting probe.
- v6, 2026-12-24: after a fourth review. The results are those of the shipped code, no longer the prototype's; `observe` logs what would have happened; a probe that may have to open its connection gets ten seconds, so a slow one is kept; a failed release and an unfair full bound are named as known limits.
- v5, 2026-12-24: after a third review. No second probe starts while one is unanswered, which bounds the shared-pool fallback to one statement; only a message the gate refused, not one out of lease budget, defers the next drain, so `observe` leaves scheduling alone.
- v4, 2026-12-24: a probe after an idle spell is taken again rather than skipped. Skipping it left a gate whose drains were more than five seconds apart, as they are under load, with no reading at all.
- v3, 2026-12-24: after a second review. The one intent per 30 seconds now also covers a bound full of hung deliveries; a given-up probe connection must close before another opens; the first probe no longer counts as calm; the `observe` metrics are named as estimates.
- v2, 2026-12-24: after a longer run and a review. The probe moved to its own connection, the floor to 2 ms and the window to an hour; grants held per drain were removed; the pause lets one intent start beside a running one; a probe deadline and a warm-up probe were added; the default became `observe` because the strict runs varied; the URL parameter change was dropped because the driver already honours it.
- v1, 2026-12-23: forks decided by precedent (paths above); three candidates compared on a local rig and judged by an independent model, whose guards are decisions 3 to 5 and 7. Issue langwatch/tasks#1473.
