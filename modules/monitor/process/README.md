# @langwatch/monitor-process

The server half of [monitor](../README.md). Monitors: the checks that run an evaluator over incoming traces, their definitions and whether one may run.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("monitor").withRepositories(monitorRepositories).withApi(MonitorModule).withTransports(…, monitorTrpcTransport).provideMiddlewareContext(…).withEventing(monitorEvaluatorCleanupEventing).withEventing(monitorAutoPauseEventing).withEventing(monitorLifecycleEventing)`, `src/monitor.module.ts:17`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`MonitorApi`)

Peers call these through the token, declared at `../contract/src/monitor.api.ts:44`; nothing else in this package is public.

#### `list`

Every monitor configured on the project, with its evaluator.

```typescript
list(input: { projectId: string }): Promise<MonitorWithEvaluator[]>;
```

#### `getById`

One monitor. Throws `MonitorNotFoundError` when the project has none.

```typescript
getById(input: MonitorIdInput): Promise<MonitorWithEvaluator>;
```

#### `listForReaders`

Every monitor as a reader of the project sees it: the query fields only where the project has release_online_evaluations_editor, and always the stored level (ADR-235 decision 5).

```typescript
listForReaders(input: { projectId: string }): Promise<MonitorWithEvaluator[]>;
```

#### `getForReaders`

{@link getById} as a reader sees it, the same way.

```typescript
getForReaders(input: MonitorIdInput): Promise<MonitorWithEvaluator>;
```

#### `findUnreadableQuerySettings`

Stored query settings this release cannot read, which {@link list} shows as unset.

```typescript
findUnreadableQuerySettings(input: MonitorIdInput): Promise<MonitorStoredQuerySetting[]>;
```

#### `describeQuery`

A draft query's match plan, or the issues that keep it from being saved (ADR-235).

```typescript
describeQuery(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription>;
```

#### `findById`

One monitor, or `undefined` when the project has none.

```typescript
findById(input: MonitorIdInput): Promise<MonitorWithEvaluator | undefined>;
```

#### `findBySlug`

The project's monitor carrying this slug, or none.

```typescript
findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]>;
```

#### `findByEvaluator`

The project's monitors that run one evaluator, by id and name.

```typescript
findByEvaluator(input: { projectId: string; evaluatorId: string; }): Promise<{ id: string; name: string }[]>;
```

#### `isNameAvailable`

```typescript
isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }>;
```

#### `assertCheckRunnable`

Refuses by name when this check cannot run; answers nothing when it can.

```typescript
assertCheckRunnable(input: MonitorRunnableCheckInput): Promise<void>;
```

#### `create`

```typescript
create(input: MonitorCreateInput): Promise<Monitor>;
```

#### `update`

```typescript
update(input: MonitorUpdateInput): Promise<Monitor>;
```

#### `patch`

Applies a partial change, keeping every field the caller did not mention.

```typescript
patch(input: MonitorPatchInput): Promise<Monitor>;
```

#### `upsertForExperiment`

```typescript
upsertForExperiment(input: MonitorExperimentUpsertInput): Promise<Monitor>;
```

#### `toggle`

```typescript
toggle(input: MonitorToggleInput): Promise<{ success: true }>;
```

#### `delete`

```typescript
delete(input: MonitorIdInput): Promise<{ success: true }>;
```

#### `getEnabledOnMessageMonitors`

```typescript
getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]>;
```

#### `listBatchSchedules`

Every enabled, per-message batch evaluation with a query and a readable schedule, across projects, oldest id first, for the batch clock (ADR-261).

```typescript
listBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]>;
```

#### `findDependents`

The enabled per-message evaluations whose query reads this one's result (ADR-254).

```typescript
findDependents(input: MonitorIdInput): Promise<MonitorDependent[]>;
```

#### `listEnabledGuardrailMonitors`

```typescript
listEnabledGuardrailMonitors(input: MonitorEnabledGuardrailInput): Promise<EnabledGuardrailMonitor[]>;
```

#### `getAllByIds`

```typescript
getAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]>;
```

#### `deleteForExperiment`

```typescript
deleteForExperiment(input: { projectId: string; experimentId: string }): Promise<void>;
```

#### `copy`

Copies the configuration into another project, evaluator and all.

```typescript
copy(input: MonitorCopyInput): Promise<Monitor>;
```

#### `replicate`

The copy itself, once the evaluator (if any) already exists in the target.

```typescript
replicate(input: MonitorReplicationInput): Promise<Monitor>;
```

#### `platformUrl`

The platform address for a monitor resource.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<MonitorUsageCount>;
```

## REST transport

### `createMonitorsRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/monitor.rest.ts:105`      |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors` |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |

#### `GET /` · `getApiMonitors`

List all online evaluation monitors for the project

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:109`.

Answers at `/api/monitors`, `/api/v1/monitors`; also, undocumented, `/api/monitors/2026-08-07`, `/api/v1/monitors/2026-08-07`, `/api/monitors/latest`, `/api/v1/monitors/latest`.

```typescript
// Response: z.array(monitorRestResponseSchema) (inline, src/transport/monitor.rest.ts:111)
```

#### `GET /:id` · `getApiMonitorsById`

Get a monitor by its ID

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:123`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
// Params: monitorRestIdParamsSchema, ../contract/src/monitor-rest.schemas.ts:57
interface Params {
  id: string;
}
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:176
```

#### `POST /` · `postApiMonitors`

Create a new online evaluation monitor

Permission `evaluations:create`. Declared at `src/transport/monitor.rest.ts:145`.

Answers at `/api/monitors`, `/api/v1/monitors`; also, undocumented, `/api/monitors/2026-08-07`, `/api/v1/monitors/2026-08-07`, `/api/monitors/latest`, `/api/v1/monitors/latest`.

```typescript
type Body = z.infer<typeof monitorRestCreateInputSchema>; // ../contract/src/monitor-rest.schemas.ts:202
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:176
```

#### `PATCH /:id` · `patchApiMonitorsById`

Update a monitor (name, enabled state, settings, etc.)

Permission `evaluations:update`. Declared at `src/transport/monitor.rest.ts:187`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:57
type Body = z.infer<typeof monitorRestUpdateInputSchema>; // ../contract/src/monitor-rest.schemas.ts:226
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:176
```

#### `POST /:id/toggle` · `postApiMonitorsByIdToggle`

Enable or disable a monitor

Permission `evaluations:update`. Declared at `src/transport/monitor.rest.ts:214`.

Answers at `/api/monitors/:id/toggle`, `/api/v1/monitors/:id/toggle`; also, undocumented, `/api/monitors/2026-08-07/:id/toggle`, `/api/v1/monitors/2026-08-07/:id/toggle`, `/api/monitors/latest/:id/toggle`, `/api/v1/monitors/latest/:id/toggle`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:57
// Body: monitorRestToggleInputSchema, ../contract/src/monitor-rest.schemas.ts:233
interface Body {
  enabled: boolean;
}
// Response: monitorRestToggledSchema, ../contract/src/monitor-rest.schemas.ts:239
interface Response {
  id: string;
  enabled: boolean;
}
```

#### `DELETE /:id` · `deleteApiMonitorsById`

Delete a monitor

Permission `evaluations:manage`. Declared at `src/transport/monitor.rest.ts:235`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:57
// Response: monitorRestDeletedSchema, ../contract/src/monitor-rest.schemas.ts:245
interface Response {
  id: string;
  deleted: boolean;
}
```

## tRPC transport

### `monitors`

Contract `../contract/src/monitor.trpc.ts:21`, router `src/transport/monitor.trpc.ts:10`.

| Procedure                   | Kind     | Gate                            | Input                                   | Output                           |
| --------------------------- | -------- | ------------------------------- | --------------------------------------- | -------------------------------- |
| `monitors.getAllForProject` | query    | Permission `evaluations:view`   | `monitorApiProjectInputSchema`          | inline                           |
| `monitors.getById`          | query    | Permission `evaluations:view`   | `monitorApiMonitorInputSchema`          | `monitorWithEvaluatorSchema`     |
| `monitors.isNameAvailable`  | mutation | Permission `evaluations:view`   | `monitorApiNameAvailabilityInputSchema` | `monitorNameAvailabilitySchema`  |
| `monitors.create`           | mutation | Permission `evaluations:create` | `monitorApiCreateInputSchema`           | `monitorSchema`                  |
| `monitors.update`           | mutation | Permission `evaluations:update` | `monitorApiUpdateInputSchema`           | `monitorSchema`                  |
| `monitors.toggle`           | mutation | Permission `evaluations:update` | `monitorApiToggleInputSchema`           | `monitorWriteAcknowledgedSchema` |
| `monitors.delete`           | mutation | Permission `evaluations:delete` | `monitorApiMonitorInputSchema`          | `monitorWriteAcknowledgedSchema` |
| `monitors.copy`             | mutation | Permission `evaluations:manage` | `monitorApiCopyInputSchema`             | `monitorSchema`                  |
| `monitors.describeQuery`    | query    | Permission `evaluations:view`   | `monitorDescribeQueryInputSchema`       | `monitorQueryDescriptionSchema`  |

```typescript
// monitors.getAllForProject
// Input: monitorApiProjectInputSchema, ../contract/src/monitor-trpc.schemas.ts:23
interface Input {
  projectId: string;
}
// Output: monitorWithEvaluatorSchema.array() (inline, ../contract/src/monitor.trpc.ts:24)

// monitors.getById
// Input: monitorApiMonitorInputSchema, ../contract/src/monitor-trpc.schemas.ts:34
interface Input {
  id: string;
  projectId: string;
}
type Output = z.infer<typeof monitorWithEvaluatorSchema>; // ../contract/src/monitor.ts:146

// monitors.isNameAvailable
// Input: monitorApiNameAvailabilityInputSchema, ../contract/src/monitor-trpc.schemas.ts:69
interface Input {
  projectId: string;
  checkId?: string;
  name: string;
}
// Output: monitorNameAvailabilitySchema, ../contract/src/monitor-trpc.schemas.ts:148
interface Output {
  available: boolean;
}

// monitors.create
type Input = z.infer<typeof monitorApiCreateInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:102
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:136

// monitors.update
type Input = z.infer<typeof monitorApiUpdateInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:126
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:136

// monitors.toggle
// Input: monitorApiToggleInputSchema, ../contract/src/monitor-trpc.schemas.ts:45
interface Input {
  id: string;
  projectId: string;
  enabled: boolean;
}
// Output: monitorWriteAcknowledgedSchema, ../contract/src/monitor-trpc.schemas.ts:140
interface Output {
  success: true;
}

// monitors.delete
type Input = z.infer<typeof monitorApiMonitorInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:34
type Output = z.infer<typeof monitorWriteAcknowledgedSchema>; // ../contract/src/monitor-trpc.schemas.ts:140

// monitors.copy
// Input: monitorApiCopyInputSchema, ../contract/src/monitor-trpc.schemas.ts:58
interface Input {
  monitorId: string;
  projectId: string;
  sourceProjectId: string;
}
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:136

// monitors.describeQuery
type Input = z.infer<typeof monitorDescribeQueryInputSchema>; // ../contract/src/monitor-query.ts:281
type Output = z.infer<typeof monitorQueryDescriptionSchema>; // ../contract/src/monitor-query.ts:313
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `monitor_auto_pause` (aggregate `global`)

Declared at `src/eventing/monitor-auto-pause.pipeline.ts:37`.

| Kind            | Name                       | Handles                                                                                   | Declared at                                      |
| --------------- | -------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| peer subscriber | `monitorErrorRateExceeded` | `lw.evaluation.monitor_error_rate_exceeded` from [evaluation](../../evaluation/README.md) | `src/eventing/monitor-auto-pause.pipeline.ts:44` |
| peer subscriber | `onlineEvaluationCapped`   | `lw.evaluation.online_evaluation_capped` from [evaluation](../../evaluation/README.md)    | `src/eventing/monitor-auto-pause.pipeline.ts:57` |

### Pipeline `monitor_evaluator_cleanup` (aggregate `global`)

Declared at `src/eventing/monitor-evaluator-cleanup.pipeline.ts:33`.

| Kind            | Name                      | Handles                                                            | Declared at                                             |
| --------------- | ------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------- |
| peer subscriber | `monitorEvaluatorDeleted` | `lw.evaluator.deleted` from [evaluator](../../evaluator/README.md) | `src/eventing/monitor-evaluator-cleanup.pipeline.ts:40` |

### Pipeline `monitor_lifecycle` (aggregate `monitor`)

Declared at `src/eventing/monitor-lifecycle.pipeline.ts:27`. Events: `monitorDeletedEventSchema`, `monitorReplicatedEventSchema`.

| Kind    | Name                      | Handles | Declared at                                     |
| ------- | ------------------------- | ------- | ----------------------------------------------- |
| command | `recordMonitorDeleted`    | –       | `src/eventing/monitor-lifecycle.pipeline.ts:32` |
| command | `recordMonitorReplicated` | –       | `src/eventing/monitor-lifecycle.pipeline.ts:33` |

## Configuration

| Kind   | Leaf            | Environment variable | Declared at                           |
| ------ | --------------- | -------------------- | ------------------------------------- |
| config | `publicBaseUrl` | `BASE_HOST`          | `../contract/src/monitor.config.ts:5` |

<!-- readme:generated:end -->
