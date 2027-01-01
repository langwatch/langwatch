# Experiment run execution on the pipeline

Status: design, every decision ruled (section 10). Ruling: ARCHITECTURE.md §9 (Alex, 2026-09-28):
"An experiment run executes on its pipeline, never in a request". Scenarios:
`experiment-run-loop.feature`.

## 1. Pipeline: extend `experiment_run_processing`

The run's aggregate already exists: `experiment_run`, keyed `makeExperimentRunKey(experimentId, runId)`,
with StartExperimentRun, RecordTargetResult, RecordEvaluatorResult, CompleteExperimentRun and
RequestWorkflowEvaluation on it, and its fold (`experimentRunState`, ClickHouse) and item map
projection already reading those events. §9 keys a process manager and its projections to the
aggregate whose events they read, and the ruling names the run's own pipeline. A second pipeline
would split one aggregate's events across two streams and lose per-aggregate ordering between a
cell's results and the run's start and completion. So: extend it. No new aggregate.

## 2. Events (reuse first; new versions are additive)

| Event                                                     | Status                 | Carries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`                                                 | new version            | today's fields plus the **plan** (D4): `concurrency`, `origin: workbench \| saved \| workflow`, `persistResults`, `actor`, `scope`, the snapshot (targets, evaluators, dataset columns, the mapping dataset id, pinned prompt and workflow versions), the scoped rows once each, and the ordered cells: phase 1 (`ordinal, rowIndex, targetId, evaluatorIds`, plus an evaluator re-run's precomputed output and trace), then phase 2 (`ordinal, rowIndex, targetId, evaluatorId`, and a setup skip when the comparison cannot be built for any row) |
| `target_result`                                           | reused unchanged       | appended by the cell command instead of the api's loop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `evaluator_result`                                        | new version, additive  | as today, plus every detail its frame showed: `errorType`, `traceback`, `domainError`, `rawResponse`, `costCurrency` (ARCHITECTURE §9). An evaluator's error is an `evaluator_result` with status `error`, never a `target_result` error                                                                                                                                                                                                                                                                                                            |
| `cell_finished`                                           | **new**                | `ordinal, phase, outcome: succeeded \| failed \| stopped \| skipped`, `error` (serialised HandledError) when failed. The cell failure event: one terminal per cell, whatever happened                                                                                                                                                                                                                                                                                                                                                               |
| `abort_requested`                                         | **new** (RunAborted)   | `requestedBy`, `occurredAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `completed`                                               | reused, two new fields | `outcome: finished \| stopped \| failed`, and `error` (serialised HandledError) when failed                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `trace_metrics_computed`, `workflow_evaluation_requested` | unchanged              |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The plan's schema is the contract's (`experiment-run-plan.ts`), so a repository can parse the fold
that keeps it. The old `started` version still parses (no plan: a run started before the cut-over is folded, never
driven). Event ids are deterministic per cell (`<runId>:<ordinal>:<phase>:<kind>[:<evaluatorId>]`), so
a re-executed cell appends duplicates the store and the fold's applied-id set drop.

## 3. Commands

- **StartExperimentRun** (api; also the worker's workflow-evaluation subscriber). Validation happens in
  the request first (load data, row bound, ownership), so every 4xx stays synchronous. Appends `started`.
- **ExecuteExperimentCell** (worker, sent by the manager's `executeCell` intent handler). Runs one row x
  target: target dispatch, then its evaluators in order, appending `target_result`, `evaluator_result`s
  and `cell_finished` as one batch, results first, each under its own record command's identity. A domain failure is an event, never a throw; only infrastructure errors throw,
  and the group queue retries them.
- **AbortExperimentRun** (api). Authorises against the run's tenant in the progress fold (the Redis
  owner record goes), sets the Redis abort flag (section 6) and appends `abort_requested`.
- **CompleteExperimentRun** (existing, sent by the manager's `complete` intent). Appends `completed`
  with the summary the manager hands it.
- **FailExperimentCell** (manager's stall intent, section 4, sent once per unfinished ordinal).
  Appends `cell_finished{failed, experiment_cell_lost}` under the same idempotency key a finishing cell
  uses, so a cell that finishes after all is dropped as a duplicate.

## 4. Process manager `experimentRunExecution`, keyed by the run's aggregate

Keyed by the aggregate id (`makeExperimentRunKey`), not the runId alone: runIds are unique only
within an experiment, and a run without one is keyed by its runId anyway (D3).

- **State:** `concurrency`, the phase-1 and phase-2 cell counts, the next unsent ordinal, a bitmap of
  finished ordinals (base64, n/8 bytes so a 5,000-cell run holds about 1 KB), `aborting`, and
  `lastActivityAt`. Counts only: the plan stays in `started` and the fold (D4).
- **`started`:** emits the first `concurrency` `executeCell` intents (`messageKey cell:<ordinal>:<phase>`),
  each carrying only `ordinal` and `phase` (D4), and arms a stall wake. The cell reads its row, target
  and evaluators from the run's fold, retrying while `started` is not folded yet.
- **`cell_finished`:** sets the ordinal's bit. Setting a set bit is a no-op, so a redelivered event,
  or a duplicate from a re-executed cell, counts once (the process inbox also dedups by event id).
  Re-arms the stall wake.
- **Phase 2 (D5):** the comparison cells are planned at start from the run's configuration and sit in
  the plan after phase 1, with any setup skip (too few variants, golden not set, variant not found)
  already on them. The manager sends none until every phase-1 bit is set, then windows them like phase
  1. Each comparison cell reads its row's variant outputs from the fold (D2) and either runs or finishes
     `skipped`, appending the skip's `evaluator_result` error first. The manager stays pure over counts.
- **Completion:** all bits of the last phase set, so emit `complete{finished}`. When aborting, complete
  once every _started_ cell has finished (section 6), with `complete{stopped}`.
- **A worker dying mid-cell:** the group queue stops seeing its heartbeat. After `activeTtlSec` (300 s)
  the job is redelivered and the cell re-runs; the deterministic event ids make that safe. The only
  unavoidable duplicate is the model spend. Repeated deaths trip the queue's poison guard and block the
  lane. The manager's stall wake (default 15 min without a `cell_finished`, precedent: scenario's
  `simulationRunExecutionWake`) then emits FailExperimentCells for every unfinished ordinal, so the run
  completes with errors instead of hanging.

## 5. Concurrency: the manager is the window (D1, ruled (b))

`concurrency = request.concurrency ?? default`. `ExperimentRunConcurrencyService` splits the project
budget (`EVAL_V3_PROJECT_CELL_BUDGET`, 24 when unset) between the runs active in the project, this one included, and the same for the
optional `EVAL_V3_GLOBAL_CELL_BUDGET` across projects: `clamp(min(floor(project / (projectActive + 1)),
floor(global / (globalActive + 1))), 1, 24)`. The budget is soft: runs keep the value they started
with, so the cells in flight can exceed it (three runs on 24 hold 24 + 12 + 8 = 44); the group queue's
per-project cap limits dispatch. Active runs live in `ExperimentRunActivityRepository`
(Redis sorted sets `eval_v3_active_runs:{active}:project:<id>` and `eval_v3_active_runs:{active}:global`,
one hash slot, scored by expiry). The api claims the run while resolving its concurrency, pinned or
not: one Lua script prunes expired members, counts the others and adds the run to both sets, so runs
started together each see the ones claimed before them. The `experimentRunActivity` subscriber
re-adds it on `started` (idempotent) and removes it on `completed`. A failed read falls back to
`runConcurrency`. Scenarios: `experiment-run-dynamic-concurrency.feature`. The value is fixed at start
and recorded in `started`. The manager sends the first `concurrency` cell intents on
`started`, then the next unsent ordinal on each `cell_finished`, so at most `concurrency` cells of one
run are in flight; phase 2 opens only once phase 1 has drained. Each cell is its own
queue group (`__routing.groupKey = <run key>:cell:<ordinal>:<phase>`, `dedupId =
<runId>:<ordinal>:<phase>`), which is work-conserving like main's semaphore, and an abort leaves
nothing queued beyond the cells already sent. Emission is serial through the manager.

## 6. Abort

AbortExperimentRun sets `eval_v3_abort:<runId>` (1 h TTL, main's key) through
`RedisExperimentRunAbortRepository`, then appends `abort_requested`. The manager sets `aborting` and
emits nothing more; phase 2 is never planned. Queued cells still dequeue, see the flag and finish at
once with `cell_finished{stopped}` without dispatching. The cell handler reads the **Redis flag** at
main's four points:

1. when the command starts (main: before the slot);
2. after its preparation, before dispatch (main: after the slot);
3. between the engine's events;
4. inside the studio stream, polled each second through `WorkflowApi.postStudioEvent({ isAborted })`.

Why the flag and not the projection: the fold lags the abort behind every result event already queued
on the aggregate, and the per-second read inside the stream must be one cheap key read. The event is
the durable record the manager honours, and the flag is the fast signal. The flag expires after an hour;
a run id is never reused, so a finished run's flag stops nothing else.

## 7. Reads

- **Two folds, split so a cell's result never rewrites the plan**, both through
  `ExperimentRunFoldRepository` in Redis (24 h TTL), with a memory twin:
  - `experimentRunPlan`: the plan `started` carried, written once, at `eval_v3_run:<runKey>:plan`.
  - `experimentRunProgress`: at main's poller key `eval_v3_run:<runId>`, read by runId alone through
    `readRunProgress` (the pollers, the SSE start and abort read it there; abort takes the run's
    experimentId and project from it). Its store reads another experiment's run of the same runId as
    empty, the collision main's key had. It holds main's poller JSON (`runId, projectId, experimentId,
experimentSlug, status, progress, total, startedAt, finishedAt, summary` with `runUrl`, `error,
domainError, traceId`), `recentEvents` (last 50, each `{seq, eventId, frame}`), `seq`, `failed`,
    the finished-cell bitmap, each row's target outputs, traces and scored verdicts for comparison
    cells, and each result's frame when the run writes its cells back or a page watches it. A cell is counted once, so a
    redelivered finish neither recounts nor streams; a redelivered start or completion changes nothing.
  - A comparison cell waits (throws, the queue retries) until every target cell's finish is folded,
    exact because a cell appends its results before its finish.
  - `experimentSlug` and `runUrl` come from the plan (optional fields the plan builder fills).
- **A polled start answers once its command is written (Alex, 2026-09-30):** `POST /:slug/run`
  without events sends its command (or, refused before its start, its failed completion), records the
  run's start at `eval_v3_run:<runId>:start` (`recordRunStart`: project, experiment, total, start
  time; 24 h TTL) and answers 200 with the run id. It never waits for the worker. Until the progress
  fold holds the run, `GET /runs/:runId` reads the start and answers main's just-registered body
  (`running`, progress 0, the planned total, `startedAt`), and abort reads its project and experiment
  from it; another project's run, or an archived experiment's, still answers `run_not_found`, and a
  run neither holds answers `run_not_found`. Once folded, the fold wins. A workflow evaluation's
  request does the same: its command sent, its start recorded with the requested total, answered.
- **Runs refused before their start:** the refusal's `completed{failed}` carries the planned `total`,
  so the poller reads it failed with that total. The ClickHouse `experimentRunState` store writes no
  row for a run that folded only its completion (`rules/experiment-run-state.rules.ts`).
- **SSE push path**, precedent: `RedisScenarioEventBroadcastChannel`.
  - The fold numbers the frames each event streams (`rules/experiment-run-frames.rules.ts`:
    `execution_started, target_result, evaluator_result, progress, stopped, done, error`). The fold
    is unbatched (`coalesceMaxBatch: 1`), so its subscriber `experimentRunFrames` (worker) publishes
    exactly its event's `{seq, frame}` on `experiment_run:<runId>` through `ExperimentRunEventStream`.
    Each event's frames are published by a job of its own, so they reach the channel in any order,
    and a redelivery republishes the same `seq`. The api stream sends them in `seq` order, each
    once: a frame that arrives early waits for the ones before it. After a second it reads the
    missing ones from `recentEvents`, and passes over one no longer kept there. A stream quiet for
    five seconds reads them too, so a lost last frame still ends it. A read is given up after a
    second.
  - `cell_started` is published by the cell command straight onto the channel, not appended. It is
    ephemeral, as main's was. It carries the last folded `seq` without advancing it, and the api
    stream passes it through undeduplicated, since only folded frames are deduplicated.
  - The api handler **subscribes first, then sends StartExperimentRun, then streams**, so it misses no
    frame. It ends on `done`, `stopped` or a run-level `error`.
  - A passed-over result that arrives late is sent when it arrives. Before the run's last frame the
    stream reads the fold's stored results and sends each one it never carried.
  - The stream names the run (`execution_started`) itself once the start is recorded, so the page can
    follow a run the worker has not folded yet.
  - **The page follows a run whose stream it lost** (`POST /execute/follow`, session door, the run's
    own project): subscribed first, then the fold's stored results and progress, then the frames
    after its `seq`. An error on the page's stream after the start was sent ends the stream without an
    error frame, since the run goes on; only the run's own completion says it failed. The page tries
    again for five minutes, then says that it lost the connection.
  - Any other client that drops the stream polls `GET /runs/:runId` over the fold. Nothing reads a
    `Last-Event-ID`.
  - Latency: one queue hop and one publish, roughly 50 to 300 ms per frame against main's
    in-process zero.
- **Polled `GET /runs/:runId`** and `/results` read the fold. Wire unchanged. Abort reads it too,
  refusing another project's run as `run_not_found`, then sets the flag and sends
  AbortExperimentRun under the fold's experimentId.
- **Saved runs (`POST /:slug/run`)** plan an `origin: saved` run credited to the key's person and send
  StartExperimentRun. Polled, the run answers at once with its link and writes the board for the
  saved dataset; streamed, it streams like `execute` and writes nothing, as main's stream did. A
  polled run refused before its start (ownership) is completed `failed` with the refusal and its
  planned total.
- **Board write-back, before `completed` (main's order):** the manager's `complete` intent carries
  the cells it counted finished. Its executor, for a run whose plan persists results, first folds the
  progress fold's kept result frames into main's draft and writes it through
  `ExperimentRunResultsWriterService`, then sends CompleteExperimentRun. While the progress fold has
  folded fewer finished cells than the manager counted, the executor throws and the outbox retries
  it; the intent's last attempt writes what is folded, so the run always completes. The manager
  completes only finished or stopped runs, so a failed run writes nothing, as main's did. The write
  is credited to the plan's actor (a person, a Langy session or a key with no person), else the API.
  It lands once per run: the write names the run as its actor's `runId`, and a redelivered intent
  whose run the experiment's version history already holds (`hasWorkbenchVersionOfRun`) writes
  nothing and bumps no version, even when a later run has written the board since.
- **Workflow evaluations:** the api sends RequestWorkflowEvaluation, records its start and answers.
  The progress fold stores the request as `running` with its slug and total (`seq` 0 until the start),
  as main registered it. The worker's subscriber prepares the run (workflow, version, dataset), plans
  it with its slug and link, and sends StartExperimentRun unless the fold shows the run already
  started; a refusal appends `completed{failed}` with the serialised HandledError (none for an unnamed
  failure) and the requested total, so the poller reads it failed with its code and total.

## 8. Collaborators per handler, and what is deleted

- **ExecuteExperimentCell:** its cell from the plan fold, and for a comparison its row's variant
  outputs from the progress fold; studio (`WorkflowApi.postStudioEvent`), cost (`ExperimentRunModelCostService`),
  evaluator reporting (`EvaluationApi.reportEvaluation`), sandbox key (`ExperimentRunSandboxCredentialService`,
  minted per cell and shared through ApiKey's Redis), connected dispatch (`AgentApi.callConnected`),
  attachments (`ExperimentAttachmentInputService`), and the abort flag.
- **The api's start:** `AgentApi.assertConnectedAgentsRunnable`, execution-data loading, and the plan:
  phase-1 cells from `ExperimentCellPlanService`, phase-2 cells and setup skips from the comparison
  planner's configuration half.
- **Deleted (round 5c):**
  - the orchestrator and driver async generator, `createEventStream`'s in-memory queue,
    `createSemaphore`, `ExperimentRunLoopService` and `ExperimentRunStorageService`;
  - `ExperimentPollingRunService` (`void runExecution`) and `ExperimentRunStateMirrorService`;
  - `ExperimentV3RunLoop`, `buildExperimentRunLoop`, the App's `run()` accessor and its runLoopOf and
    runProgressOf gates, `defaultConcurrency` (the `runConcurrency` config replaces it), and
    `connectedAgentOwnership`;
  - the imperative progress repository with its Redis store, and the Redis owner record;
  - the workflow request's in-api `createRun`: the fold registers the run, and `requestedRunIsUntouched`
    reads the fold.
  - The collaborators moved into the cell command's service unchanged; the availability refusals
    moved to `rules/experiment-run-availability.rules.ts`.

## 9. Wire against main

Unchanged: every path, method, status, body, the SSE content type and frame shapes, the polled answer
`{ runId, status: "running", total, runUrl }`, abort's `{ success, runId, message }` and the 404 for a
foreign run, and GET runs' bodies. Differences:

1. Frame latency (section 7).
2. `cell_started` frames are best-effort (ephemeral publish).
3. SSE from a closed tab no longer stops the run. Main's execute stopped when the request died,
   because the generator was the run. The run now continues and completes, and the board still fills.
4. Abort of a queued-but-unstarted cell reports it `stopped` (main never started it and sent no frame).
5. A dead worker's cell is retried after 300 s instead of failing the request.
6. Ownership refusal: unchanged observably. SSE emits the same `error` frame; a polled run answers
   started, then polls `failed` with `agent_owner_only`, as main's background run did.
7. The progress total counts the comparison cells from the start; main's total grew by them after
   phase 1. A skipped comparison row is a cell that finishes `skipped`, still with its
   `evaluator_result` error frame, where main emitted the frame outside the cell count.
8. A cell's `target_result` frame arrives with its evaluators' frames when the cell ends (one batch),
   where main streamed the target's frame before dispatching its evaluators.
9. A target, prompt or evaluator deleted after the run started fails that cell with its load error;
   main loaded everything once at start and never noticed.
10. An evaluator that throws streams as its `evaluator_result` with an `error` result, where main
    sent an `error` frame naming the evaluator; the board renders both alike (`applyRunEvent`).
11. The board write lands before `completed`, as main's did, but a slow progress fold can delay the
    completion by up to the intent's retries (about 15 s); past them the run completes with the
    cells the fold had, where main's in-process writer always had every cell.
12. A redelivered result event streams its frame again under a new `seq` (the fold keeps no applied
    event ids); the board shows the same cell. A redelivered finish, start or completion streams
    nothing.
13. A streamed saved run can be polled by its runId; main's stream kept no poller state.
14. None since 2026-09-30: a polled start or workflow evaluation answers at once, as main did, and a
    poll before the worker folds it reads the recorded start as main read its registration.

## 10. Decisions

Ruled (Alex, 2026-09-28, recorded in ARCHITECTURE.md §9):

- **D1 (b):** the manager is the concurrency window. It sends `concurrency` cell intents, then one per
  `cell_finished`, each cell its own queue group (section 5).
- **D2 (a):** phase 2 reads phase-1 outputs from the run's fold (the `results` draft of section 7),
  retrying while an output is not folded yet. No new state.
- **D3 (a):** a run without an experiment is keyed by runId alone; the ClickHouse projections skip
  it, as main skipped its ClickHouse writes.

Ruled after building began (Alex, 2026-09-28, ARCHITECTURE.md §9):

- **D4 (a):** a cell intent carries only its ordinal and phase. `started` carries the scoped plan, the
  run's fold keeps it, and each cell reads its row, target and evaluators from the fold.
- **D5 (b):** the comparison set is planned from the run's configuration at start, so per-comparison
  setup skips land in the plan. Each comparison cell reads its own row's variant outputs from the
  fold and either runs or finishes skipped. No `comparisons_planned` event, no planning command.

## 11. Tests (installation, through `createApp`: in-memory event and process store, `memoryRedisDouble()`, peer fixtures)

1. Execute to `done`: api boot and worker boot share the event store. SSE frames arrive in order,
   produced by the worker's cell commands.
2. Polled `/:slug/run`: answers started at once; GET `/runs/:runId` reads `completed` from the fold.
3. Worker workflow evaluation: `workflow_evaluation_requested` leads to a StartExperimentRun and completion.
4. Abort mid-run: the rest stop, the stream ends `stopped`, and the fold reads `stopped`.
5. Ownership refusal: `agent_owner_only` before any cell command is sent.
6. Redelivery: `cell_finished` and ExecuteExperimentCell delivered twice count once, and progress ends at the total.
7. A lost cell: a cell command that never finishes, then the stall wake fails it, and the run completes with errors.
8. Concurrency: with concurrency 2, at most two cells of one run are in flight.
9. Refusals: no Redis, no public address, and a row bound exceeded are all refused before any command.
