# @langwatch/workflow-process

The server half of [workflow](../README.md). Workflows: definitions, graph versions and the Studio DSL, and executing a workflow's components.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("workflow").withRepositories(workflowRepositories).withChannels(workflowChannels).withApi(WorkflowModule).withTransports(…, workflowTrpcTransport, workflowOptimizationTrpcTransport, workflowRunRest, workflowStudioRest, workflowExecuteSyncRest).withEventing(workflowNlpLambdaCleanupEventing).withEventing(workflowLifecycleEventing).withEventing(workflowAgentArchiveCascadeEventing).withEventing(workflowProviderSpendEventing).withTasks(…).withMigrations(…).provideMiddlewareContext(…)`, `src/workflow.module.ts:32`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`WorkflowApi`)

Callable capability exposed by the composed Workflow application.

Peers call these through the token, declared at `../contract/src/workflow.api.ts:222`; nothing else in this package is public.

#### `executeComponent`

```typescript
executeComponent(input: ExecuteWorkflowComponentInput): Promise<ExecutionState>;
```

#### `list`

```typescript
list(input: { projectId: string }): Promise<Workflow[]>;
```

#### `hasStandaloneWorkflows`

Whether a live workflow exists that is not only the graph of an agent or an evaluator.

```typescript
hasStandaloneWorkflows(input: { projectId: string }): Promise<boolean>;
```

#### `findEvaluatorWorkflows`

Every evaluator workflow, archived or not, each carrying only its published version.

```typescript
findEvaluatorWorkflows(input: { projectId: string; }): Promise<(Workflow & { versions: WorkflowVersion[] })[]>;
```

#### `getById`

```typescript
getById(input: { id: string; projectId: string; includeVersion?: boolean; }): Promise<WorkflowWithVersion>;
```

#### `getWithMigratedDsl`

One workflow with its current version, the graph upgraded to the current DSL.

```typescript
getWithMigratedDsl(input: { workflowId: string; projectId: string; }): Promise<WorkflowWithVersion>;
```

#### `assertInProject`

```typescript
assertInProject(input: { workflowId: string; projectId: string }): Promise<void>;
```

#### `listSummaries`

```typescript
listSummaries(input: { projectId: string; workflowIds: string[]; }): Promise<{ id: string; name: string }[]>;
```

#### `archiveLinked`

```typescript
archiveLinked(input: WorkflowReference): Promise<{ id: string }>;
```

#### `deleteUncommitted`

```typescript
deleteUncommitted(input: WorkflowReference): Promise<void>;
```

#### `create`

```typescript
create(input: Omit<CreateWorkflowCommand, "authorId">, by: WorkflowCaller): Promise<{ workflow: WorkflowWithVersion; version: WorkflowVersion }>;
```

#### `copyFromPermittedSource`

Copies a workflow once the caller may create workflows in its source project too.

```typescript
copyFromPermittedSource(input: Omit<CopyWorkflowCommand, "authorId">, by: WorkflowCaller): Promise<{ workflow: WorkflowWithVersion; version: WorkflowVersion }>;
```

#### `update`

```typescript
update(input: UpdateWorkflowCommand): Promise<Workflow>;
```

#### `getVersionHistory`

```typescript
getVersionHistory(input: { workflowId: string; projectId: string; mode: WorkflowVersionHistoryMode; }): Promise<WorkflowVersionHistoryEntry[]>;
```

#### `restoreVersion`

```typescript
restoreVersion(input: { versionId: string; projectId: string }): Promise<WorkflowVersion>;
```

#### `publish`

```typescript
publish(input: Omit<PublishWorkflowCommand, "actorId">, by: WorkflowCaller): Promise<Workflow>;
```

#### `unpublish`

```typescript
unpublish(input: { id: string; projectId: string }): Promise<Workflow>;
```

#### `archive`

```typescript
archive(input: ArchiveWorkflowCommand): Promise<Workflow>;
```

#### `run`

Runs a workflow synchronously, on the published version unless one is named.

```typescript
run(input: RunWorkflowCommand, opts?: WorkflowRunOptions): Promise<WorkflowRunAnswer>;
```

#### `runSynchronous`

Runs one public synchronous REST door with its named refusals.

```typescript
runSynchronous(input: RunWorkflowCommand): Promise<WorkflowRunAnswer>;
```

#### `prepareStudioEvent`

```typescript
prepareStudioEvent(input: { event: StudioClientEvent; projectId: string; /** Who the run acts as; absent, the run gets an ownerless key bound to the project. */ principal?: WorkflowRunPrincipal | undefined; }): Promise<StudioClientEvent>;
```

#### `enrichStudioEvent`

A peer's inbound Studio event, prepared the same way before it re-enters the graph.

```typescript
enrichStudioEvent(input: { event: StudioClientEvent; projectId: string; principal?: WorkflowRunPrincipal | undefined; /** False where the caller retries a pending run key itself, so the waits never stack. */ waitForPendingGrant?: boolean; }): Promise<StudioClientEvent>;
```

#### `executeStudioEventSync`

One prepared Studio event run to completion on the project's engine. An engine refusal throws `WorkflowExecutionFailedError`, an engine past `timeoutMs` (a default when absent) `WorkflowExecutionTimedOutError`; the run's own failure is in the answer's `error`.

```typescript
executeStudioEventSync(input: { projectId: string; event: StudioClientEvent; origin: WorkflowRunOrigin; causalityDepth?: number; parentTrace?: { traceId: string; parentSpanId: string }; timeoutMs?: number; /** Nobody waits for the run, so its code starts after the runs somebody waits for. */ isBackground?: boolean; signal?: AbortSignal; }): Promise<WorkflowRunAnswer>;
```

#### `executeFixedProgramSync`

One program LangWatch wrote itself, on the shared engine where the deployment has one, so it never waits for the project's own function. The run is built from the program here, so no key, secret or other graph can be sent there (ADR-287).

```typescript
executeFixedProgramSync(input: { projectId: string; program: FixedProgram; signal?: AbortSignal; }): Promise<WorkflowRunAnswer>;
```

#### `getFields`

The evaluator-fields shape a peer's guard and run read off this workflow: of `versionId` when named (refused with `WorkflowVersionNotFoundError` when it is not this workflow's), else of the current version. Always says which version the workflow publishes.

```typescript
getFields(input: { workflowId: string; projectId: string; versionId?: string | null; }): Promise<WorkflowEvaluatorFields>;
```

#### `prepareStudioDsl`

```typescript
prepareStudioDsl(input: { projectId: string; dsl: StudioWorkflow }): Promise<StudioWorkflow>;
```

#### `saveStudioVersion`

```typescript
saveStudioVersion(input: { projectId: string; workflowId: string; dsl: StudioWorkflow; autoSaved: boolean; commitMessage: string; setAsLatestVersion?: boolean; }, by: WorkflowCaller): Promise<WorkflowVersion>;
```

#### `copyStudioWorkflow`

```typescript
copyStudioWorkflow(input: CopyStudioWorkflowCommand): Promise<{ workflowId: string; dsl: StudioWorkflow }>;
```

#### `completeCode`

One Monaco completion for the editor, over whichever model answers it.

```typescript
completeCode(input: { projectId: string; body: WorkflowRestEnvelope; }): Promise<WorkflowCodeCompletionResponse>;
```

#### `streamStudioEvent`

The Studio editor's posted event, checked and prepared, answered as the engine's events. A `done` keeps the stream open one more second so a trailing frame still reaches the editor.

```typescript
streamStudioEvent(input: { body: string; /** The signed-in user the door admitted with workflows:manage at the body's project. */ userId: string; }): Promise<AsyncIterable<StudioServerEvent>>;
```

#### `postStudioEvent`

Opens one studio run and streams the engine's events back through `onEvent`.

```typescript
postStudioEvent(input: { projectId: string; event: StudioClientEvent; onEvent: (event: StudioServerEvent) => void; /** Asked before and during every read; absent means the run cannot be stopped. */ isAborted?: () => Promise<boolean>; /** Who started the run, as the engine attributes it; `workflow` when absent. */ origin?: WorkflowRunOrigin; /** False fails a run at once while the engine is away, for a page that is waiting on it. */ waitForEngine?: boolean; }): Promise<void>;
```

#### `relayExecuteSync`

One scenario turn relayed to the project's own engine: its status and body verbatim, a 504 past the turn ceiling, a 408 once `signal` aborts. `projectId` is the caller's key's project.

```typescript
relayExecuteSync(input: { projectId: string; event: ExecuteSyncRelayEvent; signal: AbortSignal; }): Promise<Response>;
```

#### `hasPerProjectEngines`

True when this deployment names a per-project engine fleet, so a scenario turn must relay.

```typescript
hasPerProjectEngines(): boolean;
```

#### `reportStudioFailure`

Where an unexpected studio failure is reported. Best effort.

```typescript
reportStudioFailure(error: unknown, context: { projectId: string }): void;
```

#### `generateCommitMessage`

A short commit message for the change between two graphs.

```typescript
generateCommitMessage(input: { projectId: string; prevDsl: StudioWorkflow; newDsl: StudioWorkflow; }): Promise<string>;
```

#### `hasProjectPermission`

```typescript
hasProjectPermission(input: { userId: string; projectId: string; permission: AuthzPermission; }): Promise<boolean>;
```

#### `listWithCopyLineage`

The project's workflows, lineage redacted to what this caller may see.

```typescript
listWithCopyLineage(input: { projectId: string; viewerUserId: string; }): Promise<WorkflowListRow[]>;
```

#### `findShuttingDownModels`

Workflows whose published version, or latest when none is, runs a model that shuts down.

```typescript
findShuttingDownModels(input: { projectId: string }): Promise<WorkflowShuttingDownModels[]>;
```

#### `findWorkflowOwner`

```typescript
findWorkflowOwner(input: { workflowId: string; projectId: string; }): Promise<Readonly<{ projectId: string }> | null>;
```

#### `findCopiesWithPath`

```typescript
findCopiesWithPath(input: { workflowId: string; projectId: string; }): Promise<readonly WorkflowCopyWithPath[] | null>;
```

#### `findWorkflowWithSource`

```typescript
findWorkflowWithSource(input: { workflowId: string; projectId: string; }): Promise<WorkflowSourceRow | null>;
```

#### `findWorkflowWithCopies`

```typescript
findWorkflowWithCopies(input: { workflowId: string; projectId: string; }): Promise<WorkflowCopiesRow | null>;
```

#### `findLatestVersionNumber`

```typescript
findLatestVersionNumber(input: { workflowId: string; projectId: string; }): Promise<Readonly<{ version: string | null }> | null>;
```

#### `listPermittedCopies`

The copies of a workflow the caller may push to.

```typescript
listPermittedCopies(input: { workflowId: string; projectId: string }, by: WorkflowCaller): Promise<WorkflowCopyRow[]>;
```

#### `syncFromSource`

Pulls the source's latest graph into this copy as its next major version.

```typescript
syncFromSource(input: { workflowId: string; projectId: string }, by: WorkflowCaller): Promise<{ workflow: WorkflowSourceRow; version: WorkflowVersion }>;
```

#### `pushToCopies`

Pushes this workflow's latest graph to the copies the caller may update.

```typescript
pushToCopies(input: { workflowId: string; projectId: string; copyIds?: string[] }, by: WorkflowCaller): Promise<WorkflowPushToCopies>;
```

#### `getRelatedEntities`

What archiving this workflow would take with it.

```typescript
getRelatedEntities(input: { workflowId: string; projectId: string; }): Promise<WorkflowRelatedEntities>;
```

#### `cascadeArchive`

A deployed agent among those it archives needs `agents:deploy` of `by`.

```typescript
cascadeArchive(input: { projectId: string; workflowId: string; unarchive?: boolean }, by: WorkflowCaller): Promise<WorkflowCascadeArchive>;
```

#### `runPublished`

```typescript
runPublished(input: { workflowId: string; projectId: string; body: Readonly<Record<string, unknown>>; principal?: WorkflowRunPrincipal | undefined; }): Promise<WorkflowRunAnswer>;
```

#### `findWorkflowFlags`

```typescript
findWorkflowFlags(input: { workflowId: string; projectId: string; }): Promise<WorkflowPublicationFlags | null>;
```

#### `getPublishedWorkflow`

```typescript
getPublishedWorkflow(input: { workflowId: string; projectId: string; }): Promise<PublishedWorkflowAnswer>;
```

#### `findWorkflowVersionById`

One stored version by id, as the process's own read carries it.

```typescript
findWorkflowVersionById(input: { versionId: string; projectId: string; }): Promise<Readonly<Record<string, unknown>> | null>;
```

#### `setWorkflowFlags`

```typescript
setWorkflowFlags(input: { workflowId: string; projectId: string; isComponent?: boolean; isEvaluator?: boolean; }): Promise<void>;
```

#### `listPublishedComponents`

```typescript
listPublishedComponents(input: { projectId: string }): Promise<unknown>;
```

#### `platformUrl`

The platform's own address for one workflow resource, from the project's slug and an already-resolved path. Built by the app itself since the REST declaration is static, with no request-scoped builder.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<WorkflowUsageCount>;
```

#### `countByModel`

Workflows whose latest, current or published version, or one of `pinnedVersionIds`, has a node on one of the models. `publishedOnly` leaves out the latest and current versions, and a workflow that is not published, as its pinned versions do not run either.

```typescript
countByModel(input: { models: readonly string[]; pinnedVersionIds: readonly string[]; publishedOnly?: boolean; }): Promise<WorkflowModelCount[]>;
```

#### `findOnModels`

The workflows {@link countByModel} counts, each with its name.

```typescript
findOnModels(input: { models: readonly string[]; pinnedVersionIds: readonly string[]; publishedOnly?: boolean; }): Promise<WorkflowModelUse[]>;
```

#### `listRunningRunners`

Of these projects, those whose runner is running: it has a function not reserved at 0.

```typescript
listRunningRunners(input: WorkflowProjectRunnersInput): Promise<{ projectIds: string[]; configured: boolean }>;
```

#### `stopProjectRunners`

Stops each project's runner at reserved concurrency 0; a project with no function is skipped. `configured: false` when the deployment has no runner fleet. A rerun answers 0.

```typescript
stopProjectRunners(input: WorkflowProjectRunnersInput): Promise<{ stopped: number; configured: boolean }>;
```

#### `resumeProjectRunners`

Clears the 0 a stop set, and only that; a rerun answers 0.

```typescript
resumeProjectRunners(input: WorkflowProjectRunnersInput): Promise<{ resumed: number; configured: boolean }>;
```

## REST transport

### `workflowExecuteSyncRest`

|             |                                                  |
| ----------- | ------------------------------------------------ |
| Declared at | `src/transport/workflow-execute-sync.rest.ts:13` |
| Base URL    | none: each route's path is its address           |
| Addressing  | literal                                          |
| Credential  | project                                          |

#### `POST /api/scenario/execute-sync` · `postApiScenarioExecuteSync`

Permission `scenarios:create`. Hidden from the OpenAPI document. Declared at `src/transport/workflow-execute-sync.rest.ts:19`.

Answers at `/api/scenario/execute-sync`.

```typescript
// Body: executeSyncRelayEventSchema, ../contract/src/workflow-rest.schemas.ts:210
type Body = Record<string, unknown>;
// Response: inline, src/transport/workflow-execute-sync.rest.ts:30
type Response = unknown;
```

### `workflowRunRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/workflow-run.rest.ts:47` |
| Base URL    | none: each route's path is its address  |
| Addressing  | literal                                 |
| Credential  | project                                 |

#### `POST /api/optimization/:workflowId/:versionId` · `postApiOptimizationByWorkflowIdByVersionId`

Run a workflow version (legacy path)

Permission `workflows:manage`. Declared at `src/transport/workflow-run.rest.ts:53`.

Answers at `/api/optimization/:workflowId/:versionId`, `/api/v1/optimization/:workflowId/:versionId`.

```typescript
// Params: workflowRunRestVersionedParamsSchema, ../contract/src/workflow-rest.schemas.ts:130
interface Params {
  workflowId: string;
  versionId: string;
}
// Body: workflowRunRestBodySchema, ../contract/src/workflow-rest.schemas.ts:111
type Body = Record<string, unknown>;
type Response = z.infer<typeof workflowRunAnswerSchema>; // ../contract/src/workflow.ts:62
```

#### `POST /api/workflows/:workflowId/run` · `postApiWorkflowsByWorkflowIdRun`

Run a workflow

Permission `workflows:manage`. Declared at `src/transport/workflow-run.rest.ts:86`.

Answers at `/api/workflows/:workflowId/run`, `/api/v1/workflows/:workflowId/run`.

```typescript
// Params: workflowRunRestParamsSchema, ../contract/src/workflow-rest.schemas.ts:119
interface Params {
  workflowId: string;
}
type Body = z.infer<typeof workflowRunRestBodySchema>; // ../contract/src/workflow-rest.schemas.ts:111
type Response = z.infer<typeof workflowRunAnswerSchema>; // ../contract/src/workflow.ts:62
```

#### `POST /api/workflows/:workflowId/:versionId/run` · `postApiWorkflowsByWorkflowIdByVersionIdRun`

Run a specific workflow version

Permission `workflows:manage`. Declared at `src/transport/workflow-run.rest.ts:117`.

Answers at `/api/workflows/:workflowId/:versionId/run`, `/api/v1/workflows/:workflowId/:versionId/run`.

```typescript
type Params = z.infer<typeof workflowRunRestVersionedParamsSchema>; // ../contract/src/workflow-rest.schemas.ts:130
type Body = z.infer<typeof workflowRunRestBodySchema>; // ../contract/src/workflow-rest.schemas.ts:111
type Response = z.infer<typeof workflowRunAnswerSchema>; // ../contract/src/workflow.ts:62
```

### `workflowStudioRest`

|             |                                            |
| ----------- | ------------------------------------------ |
| Declared at | `src/transport/workflow-studio.rest.ts:19` |
| Base URL    | none: each route's path is its address     |
| Addressing  | literal                                    |
| Credential  | browser                                    |

#### `POST /api/workflows/code-completion` · `completeWorkflowCode`

Permission `workflows:manage`. Declared at `src/transport/workflow-studio.rest.ts:25`.

Answers at `/api/workflows/code-completion`.

```typescript
// Query: workflowCodeCompletionQuerySchema, ../contract/src/workflow-rest.schemas.ts:150
interface Query {
  projectId: string;
}
// Body: workflowCodeCompletionBodySchema, ../contract/src/workflow-rest.schemas.ts:156
type Body = Record<string, unknown>;
// Response: workflowCodeCompletionResponseSchema, ../contract/src/workflow-rest.schemas.ts:185
interface Response {
  completion: string | null;
  error?: string;
  raw?: unknown;
}
```

#### `POST /api/workflows/post_event` · `postWorkflowStudioEvent`

Permission `workflows:manage`. Declared at `src/transport/workflow-studio.rest.ts:39`.

Answers at `/api/workflows/post_event`.

```typescript
// Rawbody: "text" (inline, src/transport/workflow-studio.rest.ts:44)
// Response: inline, src/transport/workflow-studio.rest.ts:51
type Response = unknown;
```

### `createWorkflowRest`

|             |                                            |
| ----------- | ------------------------------------------ |
| Declared at | `src/transport/workflow.rest.ts:69`        |
| Base URL    | `/api/workflows`, twin `/api/v1/workflows` |
| Addressing  | dated                                      |
| Credential  | project                                    |
| Versions    | `2026-08-07`                               |

#### `GET /` · `getApiWorkflows`

List all non-archived workflows for the project

Permission `workflows:view`. Declared at `src/transport/workflow.rest.ts:74`.

Answers at `/api/workflows`, `/api/v1/workflows`; also, undocumented, `/api/workflows/2026-08-07`, `/api/v1/workflows/2026-08-07`, `/api/workflows/latest`, `/api/v1/workflows/latest`.

```typescript
// Response: inline, src/transport/workflow.rest.ts:76
type Response = {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  isEvaluator: boolean;
  isComponent: boolean;
  createdAt: string;
  updatedAt: string;
  platformUrl: string;
}[];
```

#### `GET /:id` · `getApiWorkflowsById`

Get a workflow by its ID

Permission `workflows:view`. Declared at `src/transport/workflow.rest.ts:89`.

Answers at `/api/workflows/:id`, `/api/v1/workflows/:id`; also, undocumented, `/api/workflows/2026-08-07/:id`, `/api/v1/workflows/2026-08-07/:id`, `/api/workflows/latest/:id`, `/api/v1/workflows/latest/:id`.

```typescript
// Params: workflowRestParamsSchema, ../contract/src/workflow-rest.schemas.ts:47
interface Params {
  id: string;
}
// Response: workflowRestDetailSchema, ../contract/src/workflow-rest.schemas.ts:39
interface Response {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  isEvaluator: boolean;
  isComponent: boolean;
  createdAt: string;
  updatedAt: string;
  platformUrl: string;
}
```

#### `PATCH /:id` · `patchApiWorkflowsById`

Update a workflow's metadata (name, icon, description)

Permission `workflows:update`. Declared at `src/transport/workflow.rest.ts:107`.

Answers at `/api/workflows/:id`, `/api/v1/workflows/:id`; also, undocumented, `/api/workflows/2026-08-07/:id`, `/api/v1/workflows/2026-08-07/:id`, `/api/workflows/latest/:id`, `/api/v1/workflows/latest/:id`.

```typescript
type Params = z.infer<typeof workflowRestParamsSchema>; // ../contract/src/workflow-rest.schemas.ts:47
// Body: workflowRestUpdateSchema, ../contract/src/workflow-rest.schemas.ts:59
interface Body {
  name?: string;
  icon?: string;
  description?: string;
}
type Response = z.infer<typeof workflowRestDetailSchema>; // ../contract/src/workflow-rest.schemas.ts:39
```

#### `DELETE /:id` · `deleteApiWorkflowsById`

Archive (soft-delete) a workflow

Permission `workflows:manage`. Declared at `src/transport/workflow.rest.ts:129`.

Answers at `/api/workflows/:id`, `/api/v1/workflows/:id`; also, undocumented, `/api/workflows/2026-08-07/:id`, `/api/v1/workflows/2026-08-07/:id`, `/api/workflows/latest/:id`, `/api/v1/workflows/latest/:id`.

```typescript
type Params = z.infer<typeof workflowRestParamsSchema>; // ../contract/src/workflow-rest.schemas.ts:47
// Response: workflowRestArchivedSchema, ../contract/src/workflow-rest.schemas.ts:70
interface Response {
  id: string;
  archived: boolean;
}
```

## tRPC transport

### `optimization`

Contract `../contract/src/workflow-optimization.trpc.ts:22`, router `src/transport/workflow-optimization.trpc.ts:14`.

| Procedure                            | Kind     | Gate                          | Input                 | Output                            |
| ------------------------------------ | -------- | ----------------------------- | --------------------- | --------------------------------- |
| `optimization.chat`                  | mutation | Permission `workflows:manage` | inline                | `processAnswerSchema`             |
| `optimization.getPublishedWorkflow`  | query    | Permission `workflows:view`   | `workflowScopeSchema` | `processAnswerSchema`             |
| `optimization.disableAsComponent`    | mutation | Permission `workflows:update` | `workflowScopeSchema` | `workflowWriteAcknowledgedSchema` |
| `optimization.toggleSaveAsComponent` | mutation | Permission `workflows:update` | inline                | `workflowWriteAcknowledgedSchema` |
| `optimization.getComponents`         | query    | Permission `workflows:view`   | inline                | `processAnswerSchema`             |

```typescript
// optimization.chat
// Input: inline, ../contract/src/workflow-optimization.trpc.ts:25
interface Input {
  workflowId: string;
  projectId: string;
  inputMessages: Record<string, string>[];
}
// Output: processAnswerSchema, ../contract/src/workflow-optimization.trpc.ts:20
type Output = unknown;

// optimization.getPublishedWorkflow
// Input: workflowScopeSchema, ../contract/src/workflow-optimization.trpc.ts:13
interface Input {
  workflowId: string;
  projectId: string;
}
type Output = z.infer<typeof processAnswerSchema>; // ../contract/src/workflow-optimization.trpc.ts:20

// optimization.disableAsComponent
type Input = z.infer<typeof workflowScopeSchema>; // ../contract/src/workflow-optimization.trpc.ts:13
// Output: workflowWriteAcknowledgedSchema, ../contract/src/workflow.trpc-schemas.ts:211
interface Output {
  success: boolean;
}

// optimization.toggleSaveAsComponent
// Input: inline, ../contract/src/workflow-optimization.trpc.ts:38
interface Input {
  workflowId: string;
  projectId: string;
  isComponent: boolean;
  isEvaluator: boolean;
}
type Output = z.infer<typeof workflowWriteAcknowledgedSchema>; // ../contract/src/workflow.trpc-schemas.ts:211

// optimization.getComponents
// Input: inline, ../contract/src/workflow-optimization.trpc.ts:42
interface Input {
  projectId: string;
}
type Output = z.infer<typeof processAnswerSchema>; // ../contract/src/workflow-optimization.trpc.ts:20
```

### `workflow`

Contract `../contract/src/workflow.trpc.ts:59`, router `src/transport/workflow.trpc.ts:39`.

| Procedure                        | Kind     | Gate                            | Input                                         | Output                          |
| -------------------------------- | -------- | ------------------------------- | --------------------------------------------- | ------------------------------- |
| `workflow.engineMode`            | query    | Permission `workflows:view`     | `workflowApiEngineModeInputSchema`            | `workflowEngineModeSchema`      |
| `workflow.create`                | mutation | Permission `workflows:create`   | `workflowApiCreateInputSchema`                | `workflowWithNewVersionSchema`  |
| `workflow.copy`                  | mutation | Permission `workflows:create`   | `workflowApiCopyInputSchema`                  | `workflowWithNewVersionSchema`  |
| `workflow.getAll`                | query    | Permission `workflows:view`     | `workflowApiProjectInputSchema`               | inline                          |
| `workflow.getShuttingDownModels` | query    | Permission `workflows:view`     | `workflowApiProjectInputSchema`               | inline                          |
| `workflow.hasStandalone`         | query    | Permission `workflows:view`     | `workflowApiProjectInputSchema`               | inline                          |
| `workflow.getCopies`             | query    | Permission `workflows:view`     | `workflowApiWorkflowInputSchema`              | inline                          |
| `workflow.getById`               | query    | Permission `workflows:view`     | `workflowApiGetByIdInputSchema`               | `workflowWithVersionSchema`     |
| `workflow.getVersions`           | query    | Permission `workflows:view`     | `workflowApiGetVersionsInputSchema`           | inline                          |
| `workflow.restoreVersion`        | mutation | Permission `workflows:update`   | `workflowApiRestoreVersionInputSchema`        | `workflowVersionSchema`         |
| `workflow.autosave`              | mutation | Permission `workflows:update`   | `workflowApiAutosaveInputSchema`              | `workflowVersionSchema`         |
| `workflow.commitVersion`         | mutation | Permission `workflows:update`   | `workflowApiCommitVersionInputSchema`         | `workflowVersionSchema`         |
| `workflow.publish`               | mutation | Permission `workflows:update`   | `workflowApiPublishInputSchema`               | `workflowSchema`                |
| `workflow.unpublish`             | mutation | Permission `workflows:update`   | `workflowApiWorkflowInputSchema`              | `workflowSchema`                |
| `workflow.syncFromSource`        | mutation | Permission `workflows:update`   | `workflowApiWorkflowInputSchema`              | `syncedFromSourceSchema`        |
| `workflow.pushToCopies`          | mutation | Permission `workflows:update`   | `workflowApiPushToCopiesInputSchema`          | `workflowPushToCopiesSchema`    |
| `workflow.getRelatedEntities`    | query    | Permission `workflows:view`     | `workflowApiWorkflowInputSchema`              | `workflowRelatedEntitiesSchema` |
| `workflow.cascadeArchive`        | mutation | Permission `workflows:delete`   | `workflowApiArchiveInputSchema`               | `workflowCascadeArchiveSchema`  |
| `workflow.archive`               | mutation | Permission `workflows:delete`   | `workflowApiArchiveInputSchema`               | `workflowSchema`                |
| `workflow.generateCommitMessage` | mutation | Permission `workflows:update`   | `workflowApiGenerateCommitMessageInputSchema` | inline                          |
| `workflow.copyAgent`             | mutation | Permission `evaluations:manage` | `agentApiCopyRequestSchema`                   | `agentCopyCreatedSchema`        |

```typescript
// workflow.engineMode
// Input: workflowApiEngineModeInputSchema, ../contract/src/workflow.trpc-schemas.ts:41
interface Input {
  projectId: string;
}
// Output: workflowEngineModeSchema, ../contract/src/workflow.trpc-schemas.ts:292
interface Output {
  engineMode: "go";
  optimizeEnabled: false;
}

// workflow.create
type Input = z.infer<typeof workflowApiCreateInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:68
type Output = z.infer<typeof workflowWithNewVersionSchema>; // ../contract/src/workflow.trpc-schemas.ts:281

// workflow.copy
// Input: workflowApiCopyInputSchema, ../contract/src/workflow.trpc-schemas.ts:80
interface Input {
  workflowId: string;
  projectId: string;
  sourceProjectId: string;
  copyDatasets?: boolean;
}
type Output = z.infer<typeof workflowWithNewVersionSchema>; // ../contract/src/workflow.trpc-schemas.ts:281

// workflow.getAll
// Input: workflowApiProjectInputSchema, ../contract/src/workflow.trpc-schemas.ts:27
interface Input {
  projectId: string;
}
// Output: workflowListRowSchema.array() (inline, ../contract/src/workflow.trpc.ts:78)

// workflow.getShuttingDownModels
type Input = z.infer<typeof workflowApiProjectInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:27
// Output: inline, ../contract/src/workflow.trpc.ts:90
type Output = {
  workflowId: string;
  models: string[];
}[];

// workflow.hasStandalone
type Input = z.infer<typeof workflowApiProjectInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:27
// Output: inline, ../contract/src/workflow.trpc.ts:103
type Output = boolean;

// workflow.getCopies
// Input: workflowApiWorkflowInputSchema, ../contract/src/workflow.trpc-schemas.ts:38
interface Input {
  projectId: string;
  workflowId: string;
}
// Output: inline, ../contract/src/workflow.trpc.ts:107
type Output = {
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  teamName: string;
  organizationName: string;
  fullPath: string;
  hasPermission: boolean;
}[];

// workflow.getById
// Input: workflowApiGetByIdInputSchema, ../contract/src/workflow.trpc-schemas.ts:44
interface Input {
  projectId: string;
  workflowId: string;
}
type Output = z.infer<typeof workflowWithVersionSchema>; // ../contract/src/workflow.ts:149

// workflow.getVersions
// Input: workflowApiGetVersionsInputSchema, ../contract/src/workflow.trpc-schemas.ts:55
interface Input {
  projectId: string;
  workflowId: string;
  returnDSL?: boolean | "previousVersion";
}
// Output: workflowVersionHistoryEntrySchema.array() (inline, ../contract/src/workflow.trpc.ts:115)

// workflow.restoreVersion
// Input: workflowApiRestoreVersionInputSchema, ../contract/src/workflow.trpc-schemas.ts:90
interface Input {
  projectId: string;
  versionId: string;
}
type Output = z.infer<typeof workflowVersionSchema>; // ../contract/src/workflow.ts:102

// workflow.autosave
type Input = z.infer<typeof workflowApiAutosaveInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:102
type Output = z.infer<typeof workflowVersionSchema>; // ../contract/src/workflow.ts:102

// workflow.commitVersion
type Input = z.infer<typeof workflowApiCommitVersionInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:114
type Output = z.infer<typeof workflowVersionSchema>; // ../contract/src/workflow.ts:102

// workflow.publish
// Input: workflowApiPublishInputSchema, ../contract/src/workflow.trpc-schemas.ts:125
interface Input {
  projectId: string;
  workflowId: string;
  versionId: string;
}
type Output = z.infer<typeof workflowSchema>; // ../contract/src/workflow.ts:84

// workflow.unpublish
type Input = z.infer<typeof workflowApiWorkflowInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:38
type Output = z.infer<typeof workflowSchema>; // ../contract/src/workflow.ts:84

// workflow.syncFromSource
type Input = z.infer<typeof workflowApiWorkflowInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:38
// Output: syncedFromSourceSchema, ../contract/src/workflow.trpc.ts:57
type Output = unknown;

// workflow.pushToCopies
// Input: workflowApiPushToCopiesInputSchema, ../contract/src/workflow.trpc-schemas.ts:137
interface Input {
  projectId: string;
  workflowId: string;
  copyIds?: string[];
}
type Output = z.infer<typeof workflowPushToCopiesSchema>; // ../contract/src/workflow.trpc-schemas.ts:307

// workflow.getRelatedEntities
type Input = z.infer<typeof workflowApiWorkflowInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:38
// Output: workflowRelatedEntitiesSchema, ../contract/src/workflow.trpc-schemas.ts:317
interface Output {
  agents: {
    id: string;
    name: string;
  }[];
}

// workflow.cascadeArchive
// Input: workflowApiArchiveInputSchema, ../contract/src/workflow.trpc-schemas.ts:148
interface Input {
  projectId: string;
  workflowId: string;
  unarchive?: boolean;
}
type Output = z.infer<typeof workflowCascadeArchiveSchema>; // ../contract/src/workflow.trpc-schemas.ts:328

// workflow.archive
type Input = z.infer<typeof workflowApiArchiveInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:148
type Output = z.infer<typeof workflowSchema>; // ../contract/src/workflow.ts:84

// workflow.generateCommitMessage
type Input = z.infer<typeof workflowApiGenerateCommitMessageInputSchema>; // ../contract/src/workflow.trpc-schemas.ts:159
// Output: inline, ../contract/src/workflow.trpc.ts:159
type Output = string;

// workflow.copyAgent
// Input: agentApiCopyRequestSchema, ../../agent/contract/src/agent.schemas.ts:73
interface Input {
  agentId: string;
  projectId: string;
  sourceProjectId: string;
  newAgentId?: string;
}
// Output: agentCopyCreatedSchema, ../../agent/contract/src/agent.queries.ts:215
interface Output {
  id: string;
  projectId: string;
  name: string;
  copiedFromAgentId: string;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `workflow_agent_archive_cascade` (aggregate `global`)

Declared at `src/eventing/workflow-agent-archive-cascade.pipeline.ts:29`.

| Kind            | Name                    | Handles                                                 | Declared at                                                  |
| --------------- | ----------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| peer subscriber | `workflowAgentArchived` | `lw.agent.archived` from [agent](../../agent/README.md) | `src/eventing/workflow-agent-archive-cascade.pipeline.ts:36` |

### Pipeline `workflow_lifecycle` (aggregate `workflow`)

Declared at `src/eventing/workflow-lifecycle.pipeline.ts:41`. Events: `workflowCreatedEventSchema`, `workflowVersionSavedEventSchema`, `workflowArchivedEventSchema`, `workflowChangedEventSchema`.

| Kind    | Name                         | Handles | Declared at                                      |
| ------- | ---------------------------- | ------- | ------------------------------------------------ |
| command | `recordWorkflowCreated`      | –       | `src/eventing/workflow-lifecycle.pipeline.ts:51` |
| command | `recordWorkflowVersionSaved` | –       | `src/eventing/workflow-lifecycle.pipeline.ts:52` |
| command | `recordWorkflowArchived`     | –       | `src/eventing/workflow-lifecycle.pipeline.ts:53` |
| command | `recordWorkflowChanged`      | –       | `src/eventing/workflow-lifecycle.pipeline.ts:54` |

### Pipeline `workflow_nlp_lambda_cleanup` (aggregate `global`)

Declared at `src/eventing/workflow-nlp-lambda-cleanup.pipeline.ts:31`.

| Kind            | Name                       | Handles                                                                                      | Declared at                                               |
| --------------- | -------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| process manager | `workflowNlpLambdaCleanup` | every 1 d (`NLP_LAMBDA_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/workflow-nlp-lambda-cleanup.pipeline.ts:36` |

### Pipeline `workflow_provider_spend` (aggregate `workflow_provider_usage`)

Declared at `src/eventing/workflow-provider-spend.pipeline.ts:51`. Events: `providerUsageWriteRequestedEventSchema`.

| Kind            | Name                        | Handles                               | Declared at                                           |
| --------------- | --------------------------- | ------------------------------------- | ----------------------------------------------------- |
| command         | `requestProviderUsageWrite` | –                                     | `src/eventing/workflow-provider-spend.pipeline.ts:56` |
| process manager | `workflowProviderSpend`     | intents `writeProviderUsage` (outbox) | `src/eventing/workflow-provider-spend.pipeline.ts:57` |

### Tasks

Run by the tasks process, before serve.

| Task                              | Class                              | Declared at                                            |
| --------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `workflow-provider-usage-reenter` | `WorkflowProviderUsageReenterTask` | `src/tasks/workflow-provider-usage-reenter.task.ts:15` |

## Configuration

| Kind   | Leaf                         | Environment variable                      | Declared at                              |
| ------ | ---------------------------- | ----------------------------------------- | ---------------------------------------- |
| secret | `nlpLambdaFleet`             | `LANGWATCH_NLP_LAMBDA_CONFIG`             | `src/app/workflow.app.ts:552`            |
| secret | `nlpInternal`                | `LANGWATCH_NLP_INTERNAL_SECRET`           | `src/app/workflow.app.ts:553`            |
| secret | `s3KeySalt`                  | `S3_KEY_SALT`                             | `src/app/workflow.app.ts:554`            |
| config | `nlpServiceUrl`              | `LANGWATCH_NLP_SERVICE`                   | `../contract/src/workflow.config.ts:127` |
| config | `stagingThresholdBytes`      | `LANGEVALS_STAGING_THRESHOLD_BYTES`       | `../contract/src/workflow.config.ts:129` |
| config | `stagingTtlSeconds`          | `LANGEVALS_STAGING_TTL_SECONDS`           | `../contract/src/workflow.config.ts:130` |
| config | `relayTurnCeilingMs`         | `NLP_FETCH_MAX_TIMEOUT_MS`                | `../contract/src/workflow.config.ts:132` |
| config | `publicBaseUrl`              | `BASE_HOST`                               | `../contract/src/workflow.config.ts:134` |
| config | `nlpCodeBlockTimeoutSeconds` | `NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS` | `../contract/src/workflow.config.ts:136` |
| config | `isSaas`                     | `IS_SAAS`                                 | `../contract/src/workflow.config.ts:138` |
| config | `blockLocalHttpCalls`        | `BLOCK_LOCAL_HTTP_CALLS`                  | `../contract/src/workflow.config.ts:139` |
| config | `allowedProxyHosts`          | `ALLOWED_PROXY_HOSTS`                     | `../contract/src/workflow.config.ts:140` |
| config | `deploymentEnvironment`      | `ENVIRONMENT`                             | `../contract/src/workflow.config.ts:141` |
| config | `privateEndpointsVerifyKey`  | `LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY`  | `../contract/src/workflow.config.ts:146` |

<!-- readme:generated:end -->
