# @langwatch/monitor-process

The server half of [monitor](../README.md). Monitors: the checks that run an evaluator over incoming traces, their definitions and whether one may run.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("monitor").withRepositories(monitorRepositories).withChannels(monitorChannels).withApi(MonitorModule).withTransports(…, monitorTrpcTransport).provideMiddlewareContext(…).withEventing(monitorEvaluatorCleanupEventing).withEventing(monitorAutoPauseEventing).withEventing(monitorLifecycleEventing).withMigrations(…)`, `src/monitor.module.ts:19`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`MonitorApi`)

Peers call these through the token, declared at `../contract/src/monitor.api.ts:102`; nothing else in this package is public.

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

#### `rewriteQuery`

A draft query changed as asked in plain words, on the project's own model. A query the check refuses is answered as its issues, never as a query.

```typescript
rewriteQuery(input: MonitorRewriteQueryInput): Promise<MonitorQueryRewrite>;
```

#### `describeQuery`

A draft query's match plan, or the issues that keep it from being saved (ADR-235).

```typescript
describeQuery(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription>;
```

#### `getQueryDefaults`

The query and end rule a new online evaluation starts with, and whether it can carry them.

```typescript
getQueryDefaults(input: { projectId: string; level: MonitorLevelInput; /** Also answers what this evaluator reads; throws `EvaluatorNotFoundError` when none has it. */ evaluatorId?: string | undefined; }): Promise<MonitorQueryDefaults>;
```

#### `applyTemplates`

Turns evaluator templates on, an evaluator and an online evaluation each, after checking every one can be made (ADR-265).

```typescript
applyTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorAppliedTemplates>;
```

#### `previewTemplates`

What {@link applyTemplates} would turn on, after the same checks and the same refusals.

```typescript
previewTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorTemplatesPreview>;
```

#### `findTemplateSpanNames`

The tool span names the project sent in the last 7 days, most sent first.

```typescript
findTemplateSpanNames(input: { projectId: string }): Promise<MonitorTemplateSpanNames>;
```

#### `findEvaluatorSuggestions`

What to build an evaluator for, from the project's latest traces, kept for a day. Empty, with no model called, when the project sent none in the last 7 days or hides a text from anyone.

```typescript
findEvaluatorSuggestions(input: { projectId: string }): Promise<MonitorEvaluatorSuggestions>;
```

#### `getPiiCheckTerms`

Whether the price of the project's PII checks is accepted, and whether they are paused.

```typescript
getPiiCheckTerms(input: { projectId: string; /** Reads both amounts as null without `cost:view`. */ viewer: Readonly<{ id: string }>; }): Promise<MonitorPiiCheckTerms>;
```

#### `acceptPiiChecksPrice`

Refused with `pii_checks_price_admin_only` for anyone but an organization admin.

```typescript
acceptPiiChecksPrice(input: { projectId: string; userId: string }): Promise<void>;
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
findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<{ id: string; name: string }[]>;
```

#### `findGuardrailsByEvaluator`

The guardrails that run one evaluator, on or off, each with the version it runs.

```typescript
findGuardrailsByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorWithEvaluator[]>;
```

#### `isNameAvailable`

```typescript
isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }>;
```

#### `create`

Refuses, before anything is written, a check type or settings no run can use.

```typescript
create(input: MonitorCreateInput): Promise<Monitor>;
```

#### `previewCreate`

What {@link create} would switch on, after the same checks and the same refusals.

```typescript
previewCreate(input: MonitorCreateInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview>;
```

#### `update`

```typescript
update(input: MonitorUpdateInput): Promise<Monitor>;
```

#### `patch`

Applies a partial change, keeping every field the caller did not mention. A query sent with a `revision` resumes a monitor that paused itself, as saving its settings does.

```typescript
patch(input: MonitorPatchInput): Promise<Monitor>;
```

#### `previewPatch`

What a patch would switch on or let cost more, refused as {@link patch} refuses it.

```typescript
previewPatch(input: MonitorPatchInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview>;
```

#### `previewEnable`

What {@link toggle} would switch on when it enables.

```typescript
previewEnable(input: MonitorIdInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview>;
```

#### `findRunningByEvaluator`

The monitors that are on and run this evaluator, for whoever asks before it changes.

```typescript
findRunningByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorRunningEvaluator[]>;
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

#### `listOnMessageMonitors`

Every enabled evaluation of arriving traces, across projects, by id, for the daily checks.

```typescript
listOnMessageMonitors(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]>;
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

#### `moveToQueries`

The upgrade's move of an organization's online evaluations onto queries and engines; system only, no route. A dry run writes nothing and reports what it would do.

```typescript
moveToQueries(input: MonitorMoveInput): Promise<MonitorMoveReport>;
```

#### `countByOwnModel`

Monitors with no saved evaluator whose own settings name a model, in every project.

```typescript
countByOwnModel(input: { models: readonly string[] }): Promise<MonitorModelCount[]>;
```

#### `findEnabledOnModels`

Enabled monitors on the models or the evaluators, in every project, oldest first (staff).

```typescript
findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRun[]>;
```

#### `findPromptConditions`

Monitors whose own judge prompt holds `{% %}` tags, in every project, by id (staff).

```typescript
findPromptConditions(input: MonitorPromptConditionsQuery): Promise<MonitorPromptConditions[]>;
```

## REST transport

### `createMonitorsRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/monitor.rest.ts:236`      |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors` |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |

#### `GET /` · `getApiMonitors`

List all online evaluation monitors for the project

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:240`.

Answers at `/api/monitors`, `/api/v1/monitors`; also, undocumented, `/api/monitors/2026-08-07`, `/api/v1/monitors/2026-08-07`, `/api/monitors/latest`, `/api/v1/monitors/latest`.

```typescript
// Response: z.array(monitorRestResponseSchema) (inline, src/transport/monitor.rest.ts:242)
```

#### `GET /template-span-names` · `getApiMonitorsTemplateSpanNames`

List template span names

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:254`.

Answers at `/api/monitors/template-span-names`, `/api/v1/monitors/template-span-names`; also, undocumented, `/api/monitors/2026-08-07/template-span-names`, `/api/v1/monitors/2026-08-07/template-span-names`, `/api/monitors/latest/template-span-names`, `/api/v1/monitors/latest/template-span-names`.

```typescript
// Response: monitorTemplateSpanNamesSchema, ../contract/src/monitor-template.ts:98
interface Response {
  names: {
    name: string;
    count: number;
  }[];
}
```

#### `GET /defaults` · `getApiMonitorsDefaults`

Get the default query

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:265`.

Answers at `/api/monitors/defaults`, `/api/v1/monitors/defaults`; also, undocumented, `/api/monitors/2026-08-07/defaults`, `/api/v1/monitors/2026-08-07/defaults`, `/api/monitors/latest/defaults`, `/api/v1/monitors/latest/defaults`.

```typescript
// Query: monitorRestDefaultsQuerySchema, ../contract/src/monitor-default-query.ts:191
interface Query {
  level?: "trace" | "thread" | "conversation" | "batch";
  evaluatorId?: string;
}
type Response = z.infer<typeof monitorQueryDefaultsSchema>; // ../contract/src/monitor-default-query.ts:174
```

#### `POST /describe-query` · `postApiMonitorsDescribeQuery`

Check a query

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:284`.

Answers at `/api/monitors/describe-query`, `/api/v1/monitors/describe-query`; also, undocumented, `/api/monitors/2026-08-07/describe-query`, `/api/v1/monitors/2026-08-07/describe-query`, `/api/monitors/latest/describe-query`, `/api/v1/monitors/latest/describe-query`.

```typescript
// Body: monitorDescribeQueryInputSchema.omit({ projectId: true }) (inline, src/transport/monitor.rest.ts:286)
type Response = z.infer<typeof monitorQueryDescriptionSchema>; // ../contract/src/monitor-query.ts:401
```

#### `POST /templates/apply` · `postApiMonitorsTemplatesApply`

Turn on templates

Permission `evaluations:create`. Declared at `src/transport/monitor.rest.ts:298`.

Answers at `/api/monitors/templates/apply`, `/api/v1/monitors/templates/apply`; also, undocumented, `/api/monitors/2026-08-07/templates/apply`, `/api/v1/monitors/2026-08-07/templates/apply`, `/api/monitors/latest/templates/apply`, `/api/v1/monitors/latest/templates/apply`.

```typescript
// Body: applyTemplatesBodySchema, src/transport/monitor.rest.ts:124
interface Body {
  templates: {
    templateId: string;
    span?: string;
  }[];
  models?: {
    llmJudge?: string;
    decision?: string;
  };
}
// Response: monitorAppliedTemplatesSchema, ../contract/src/monitor-template.ts:88
interface Response {
  created: {
    templateId: string;
    monitorId: string;
    evaluatorId: string;
    name: string;
  }[];
}
```

#### `GET /:id` · `getApiMonitorsById`

Get a monitor by its ID

Permission `evaluations:view`. Declared at `src/transport/monitor.rest.ts:318`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
// Params: monitorRestIdParamsSchema, ../contract/src/monitor-rest.schemas.ts:64
interface Params {
  id: string;
}
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:198
```

#### `POST /` · `postApiMonitors`

Create a new online evaluation monitor. A checkType no evaluator has, or parameters its settings refuse, is refused.

Permission `evaluations:create`. Declared at `src/transport/monitor.rest.ts:339`.

Answers at `/api/monitors`, `/api/v1/monitors`; also, undocumented, `/api/monitors/2026-08-07`, `/api/v1/monitors/2026-08-07`, `/api/monitors/latest`, `/api/v1/monitors/latest`.

```typescript
type Body = z.infer<typeof monitorRestCreateInputSchema>; // ../contract/src/monitor-rest.schemas.ts:228
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:198
```

#### `PATCH /:id` · `patchApiMonitorsById`

Update a monitor (name, enabled state, settings, etc.)

Permission `evaluations:update`. Declared at `src/transport/monitor.rest.ts:366`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:64
type Body = z.infer<typeof monitorRestUpdateInputSchema>; // ../contract/src/monitor-rest.schemas.ts:258
type Response = z.infer<typeof monitorRestResponseSchema>; // ../contract/src/monitor-rest.schemas.ts:198
```

#### `POST /:id/toggle` · `postApiMonitorsByIdToggle`

Enable or disable a monitor

Permission `evaluations:update`. Declared at `src/transport/monitor.rest.ts:394`.

Answers at `/api/monitors/:id/toggle`, `/api/v1/monitors/:id/toggle`; also, undocumented, `/api/monitors/2026-08-07/:id/toggle`, `/api/v1/monitors/2026-08-07/:id/toggle`, `/api/monitors/latest/:id/toggle`, `/api/v1/monitors/latest/:id/toggle`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:64
// Body: monitorRestToggleInputSchema, ../contract/src/monitor-rest.schemas.ts:265
interface Body {
  enabled: boolean;
}
// Response: monitorRestToggledSchema, ../contract/src/monitor-rest.schemas.ts:271
interface Response {
  id: string;
  enabled: boolean;
}
```

#### `DELETE /:id` · `deleteApiMonitorsById`

Delete a monitor

Permission `evaluations:delete`. Declared at `src/transport/monitor.rest.ts:415`.

Answers at `/api/monitors/:id`, `/api/v1/monitors/:id`; also, undocumented, `/api/monitors/2026-08-07/:id`, `/api/v1/monitors/2026-08-07/:id`, `/api/monitors/latest/:id`, `/api/v1/monitors/latest/:id`.

```typescript
type Params = z.infer<typeof monitorRestIdParamsSchema>; // ../contract/src/monitor-rest.schemas.ts:64
// Response: monitorRestDeletedSchema, ../contract/src/monitor-rest.schemas.ts:277
interface Response {
  id: string;
  deleted: boolean;
}
```

## tRPC transport

### `monitors`

Contract `../contract/src/monitor.trpc.ts:34`, router `src/transport/monitor.trpc.ts:10`.

| Procedure                       | Kind     | Gate                                            | Input                                   | Output                              |
| ------------------------------- | -------- | ----------------------------------------------- | --------------------------------------- | ----------------------------------- |
| `monitors.getAllForProject`     | query    | Permission `evaluations:view`                   | `monitorApiProjectInputSchema`          | inline                              |
| `monitors.getById`              | query    | Permission `evaluations:view`                   | `monitorApiMonitorInputSchema`          | `monitorWithEvaluatorSchema`        |
| `monitors.isNameAvailable`      | mutation | Permission `evaluations:view`                   | `monitorApiNameAvailabilityInputSchema` | `monitorNameAvailabilitySchema`     |
| `monitors.create`               | mutation | Permission `evaluations:create`                 | `monitorApiCreateInputSchema`           | `monitorSchema`                     |
| `monitors.update`               | mutation | Permission `evaluations:update`                 | `monitorApiUpdateInputSchema`           | `monitorSchema`                     |
| `monitors.patch`                | mutation | Permission `evaluations:update`                 | `monitorApiPatchInputSchema`            | `monitorSchema`                     |
| `monitors.toggle`               | mutation | Permission `evaluations:update`                 | `monitorApiToggleInputSchema`           | `monitorWriteAcknowledgedSchema`    |
| `monitors.delete`               | mutation | Permission `evaluations:delete`                 | `monitorApiMonitorInputSchema`          | `monitorWriteAcknowledgedSchema`    |
| `monitors.copy`                 | mutation | Permission `evaluations:manage`                 | `monitorApiCopyInputSchema`             | `monitorSchema`                     |
| `monitors.describeQuery`        | query    | Permission `evaluations:view`                   | `monitorDescribeQueryInputSchema`       | `monitorQueryDescriptionSchema`     |
| `monitors.rewriteQuery`         | mutation | Permission `evaluations:manage`                 | `monitorRewriteQueryInputSchema`        | `monitorQueryRewriteSchema`         |
| `monitors.applyTemplates`       | mutation | Permission `evaluations:create`                 | `monitorApplyTemplatesInputSchema`      | `monitorAppliedTemplatesSchema`     |
| `monitors.templateSpanNames`    | query    | Permission `evaluations:view`                   | `monitorApiProjectInputSchema`          | `monitorTemplateSpanNamesSchema`    |
| `monitors.evaluatorSuggestions` | query    | Permission `traces:view and evaluations:manage` | `monitorApiProjectInputSchema`          | `monitorEvaluatorSuggestionsSchema` |
| `monitors.getPiiCheckTerms`     | query    | Permission `evaluations:view`                   | `monitorApiProjectInputSchema`          | `monitorPiiCheckTermsSchema`        |
| `monitors.acceptPiiChecksPrice` | mutation | Permission `organization:manage, via projectId` | `monitorApiProjectInputSchema`          | `monitorWriteAcknowledgedSchema`    |

```typescript
// monitors.getAllForProject
// Input: monitorApiProjectInputSchema, ../contract/src/monitor-trpc.schemas.ts:23
interface Input {
  projectId: string;
}
// Output: monitorWithEvaluatorSchema.array() (inline, ../contract/src/monitor.trpc.ts:37)

// monitors.getById
// Input: monitorApiMonitorInputSchema, ../contract/src/monitor-trpc.schemas.ts:34
interface Input {
  id: string;
  projectId: string;
}
type Output = z.infer<typeof monitorWithEvaluatorSchema>; // ../contract/src/monitor.ts:186

// monitors.isNameAvailable
// Input: monitorApiNameAvailabilityInputSchema, ../contract/src/monitor-trpc.schemas.ts:86
interface Input {
  projectId: string;
  checkId?: string;
  name: string;
}
// Output: monitorNameAvailabilitySchema, ../contract/src/monitor-trpc.schemas.ts:188
interface Output {
  available: boolean;
}

// monitors.create
type Input = z.infer<typeof monitorApiCreateInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:121
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:176

// monitors.update
type Input = z.infer<typeof monitorApiUpdateInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:146
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:176

// monitors.patch
type Input = z.infer<typeof monitorApiPatchInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:166
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:176

// monitors.toggle
// Input: monitorApiToggleInputSchema, ../contract/src/monitor-trpc.schemas.ts:62
interface Input {
  id: string;
  projectId: string;
  enabled: boolean;
}
// Output: monitorWriteAcknowledgedSchema, ../contract/src/monitor-trpc.schemas.ts:180
interface Output {
  success: true;
}

// monitors.delete
type Input = z.infer<typeof monitorApiMonitorInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:34
type Output = z.infer<typeof monitorWriteAcknowledgedSchema>; // ../contract/src/monitor-trpc.schemas.ts:180

// monitors.copy
// Input: monitorApiCopyInputSchema, ../contract/src/monitor-trpc.schemas.ts:75
interface Input {
  monitorId: string;
  projectId: string;
  sourceProjectId: string;
}
type Output = z.infer<typeof monitorSchema>; // ../contract/src/monitor.ts:176

// monitors.describeQuery
type Input = z.infer<typeof monitorDescribeQueryInputSchema>; // ../contract/src/monitor-query.ts:327
type Output = z.infer<typeof monitorQueryDescriptionSchema>; // ../contract/src/monitor-query.ts:401

// monitors.rewriteQuery
type Input = z.infer<typeof monitorRewriteQueryInputSchema>; // ../contract/src/monitor-query.ts:365
type Output = z.infer<typeof monitorQueryRewriteSchema>; // ../contract/src/monitor-query.ts:382

// monitors.applyTemplates
// Input: monitorApplyTemplatesInputSchema, ../contract/src/monitor-template.ts:57
interface Input {
  projectId: string;
  templates: {
    templateId: string;
    span?: string;
  }[];
  models?: {
    llmJudge?: string;
    decision?: string;
  };
}
type Output = z.infer<typeof monitorAppliedTemplatesSchema>; // ../contract/src/monitor-template.ts:88

// monitors.templateSpanNames
type Input = z.infer<typeof monitorApiProjectInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:23
type Output = z.infer<typeof monitorTemplateSpanNamesSchema>; // ../contract/src/monitor-template.ts:98

// monitors.evaluatorSuggestions
type Input = z.infer<typeof monitorApiProjectInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:23
// Output: monitorEvaluatorSuggestionsSchema, ../contract/src/monitor-template.ts:108
interface Output {
  suggestions: string[];
}

// monitors.getPiiCheckTerms
type Input = z.infer<typeof monitorApiProjectInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:23
// Output: monitorPiiCheckTermsSchema, ../contract/src/monitor-trpc.schemas.ts:50
interface Output {
  kind: "not_accepted" | "charged" | "kept_free" | "licensed";
  monthlyMaximumNanoUsd: number | null;
  usedNanoUsd: number | null;
  pausedUntil: number | null;
}

// monitors.acceptPiiChecksPrice
type Input = z.infer<typeof monitorApiProjectInputSchema>; // ../contract/src/monitor-trpc.schemas.ts:23
type Output = z.infer<typeof monitorWriteAcknowledgedSchema>; // ../contract/src/monitor-trpc.schemas.ts:180
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `monitor_auto_pause` (aggregate `global`)

Declared at `src/eventing/monitor-auto-pause.pipeline.ts:41`.

| Kind            | Name                       | Handles                                                                                   | Declared at                                      |
| --------------- | -------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| peer subscriber | `monitorErrorRateExceeded` | `lw.evaluation.monitor_error_rate_exceeded` from [evaluation](../../evaluation/README.md) | `src/eventing/monitor-auto-pause.pipeline.ts:48` |
| peer subscriber | `monitorQueryRefused`      | `lw.evaluation.monitor_query_refused` from [evaluation](../../evaluation/README.md)       | `src/eventing/monitor-auto-pause.pipeline.ts:61` |
| peer subscriber | `onlineEvaluationCapped`   | `lw.evaluation.online_evaluation_capped` from [evaluation](../../evaluation/README.md)    | `src/eventing/monitor-auto-pause.pipeline.ts:67` |
| peer subscriber | `onlineEvaluationResumed`  | `lw.evaluation.online_evaluation_resumed` from [evaluation](../../evaluation/README.md)   | `src/eventing/monitor-auto-pause.pipeline.ts:72` |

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
| config | `isSaas`        | `IS_SAAS`            | `../contract/src/monitor.config.ts:6` |

<!-- readme:generated:end -->
