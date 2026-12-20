# @langwatch/suite-process

The server half of [suite](../README.md). Suites (run plans): their definitions, the scenario references they hold and their run history.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("suite").withRepositories(suiteRepositories).withApi(SuiteModule).withTransports(…, …, …, suiteTrpcTransport, testSuiteTrpcTransport).provideMiddlewareContext(…).withEventing(suiteRunProcessingEventing).withMigrations(…).withIdIndexes(SUITE_ID_INDEXES, …)`, `src/suite.module.ts:22`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`SuiteApi`)

Callable capability exposed by the composed Suite application.

Peers call these through the token, declared at `../contract/src/suite.api.ts:46`; nothing else in this package is public.

#### `listByIds`

```typescript
listByIds(input: { projectId: string; ids: readonly string[] }): Promise<Suite[]>;
```

#### `list`

```typescript
list(input: { projectId: string; includeArchived?: boolean }): Promise<Suite[]>;
```

#### `listRunPlans`

The project's run plans with their own evaluators and a link into the interface it reads.

```typescript
listRunPlans(input: { projectId: string; projectSlug: string; includeArchived?: boolean; }): Promise<RunPlanWire[]>;
```

#### `getRunPlan`

One run plan as `listRunPlans` answers it; a missing id or a test suite id is not found.

```typescript
getRunPlan(input: { projectId: string; projectSlug: string; id: string }): Promise<RunPlanWire>;
```

#### `listTestSuites`

```typescript
listTestSuites(input: { projectId: string; includeArchived?: boolean; }): Promise<ScenarioTestSuite[]>;
```

#### `resolveActiveScenarioNames`

```typescript
resolveActiveScenarioNames(input: { scenarioIds: string[]; projectId: string; }): Promise<{ id: string; name: string }[]>;
```

#### `getByIdOrTestSuite`

```typescript
getByIdOrTestSuite(input: SuiteIdInput): Promise< Readonly<{ kind: "suite"; suite: Suite } | { kind: "test_suite"; testSuite: ScenarioTestSuite }> >;
```

#### `resolveArchivedNames`

The organization is the application's to resolve, so no caller states it.

```typescript
resolveArchivedNames(input: Omit<SuiteArchivedNamesInput, "organizationId">): Promise<{ scenarios: Record<string, string>; targets: Record<string, string> }>;
```

#### `getInternalSuiteSummaries`

```typescript
getInternalSuiteSummaries(input: SimulationProjectDateRangeInput): Promise<SimulationExternalSetSummary[]>;
```

#### `create`

```typescript
create(input: CreateSuiteCommand): Promise<Suite>;
```

#### `createTestSuite`

```typescript
createTestSuite(input: ScenarioTestSuiteCreateInput): Promise<ScenarioTestSuite>;
```

#### `listTemplates`

Every shipped suite template in gallery order: archetypes first, then red team packs.

```typescript
listTemplates(input: { projectId: string }): Promise<SuiteTemplate[]>;
```

#### `applyTemplate`

Creates a test suite from a template fitted to the agent, with every scenario filed in it.

```typescript
applyTemplate(input: ApplySuiteTemplateTrpcInput, by: ScenarioCaller, author?: ScenarioActor): Promise<AppliedSuiteTemplate>;
```

#### `update`

```typescript
update(input: UpdateSuiteCommand): Promise< Readonly<{ kind: "suite"; suite: Suite } | { kind: "test_suite"; testSuite: ScenarioTestSuite }> >;
```

#### `duplicate`

```typescript
duplicate(input: SuiteIdInput): Promise<Suite>;
```

#### `archive`

```typescript
archive(input: SuiteIdInput): Promise<Suite>;
```

#### `archiveTestSuite`

```typescript
archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite>;
```

#### `renameTestSuite`

```typescript
renameTestSuite(input: ScenarioTestSuiteIdInput & { name: string }): Promise<ScenarioTestSuite>;
```

#### `updateTestSuite`

Edits what a test suite declares: its name, the fields it declares, the evaluators attached to it. Send only what changes.

```typescript
updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite>;
```

#### `run`

```typescript
run(input: Omit<SuiteRunInput, "organizationId">): Promise<SuiteRunResult & { planSlug: string; shadowedEvaluators?: ShadowedEvaluator[] }>;
```

#### `runAll`

```typescript
runAll(input: Omit<SuiteRunAllInput, "organizationId">): Promise<SuiteRunAllResult>;
```

#### `runPlan`

```typescript
runPlan(input: Omit<SuiteRunPlanInput, "organizationId">): Promise<SuiteRunPlanResult>;
```

#### `cancelRun`

Stops a suite run: cancels its runs in flight and tells the suite run to queue no more, so a capped suite run between two runs stops too.

```typescript
cancelRun(input: CancelScenarioBatchInput): Promise<ScenarioCancelBatchRunResult>;
```

#### `getHeldBackRuns`

The runs this plan's capped suite runs hold back, and those they closed before queueing.

```typescript
getHeldBackRuns(input: HeldBackRunsTrpcInput): Promise<SuiteRunHeldBackRun[]>;
```

#### `getOrganizationId`

```typescript
getOrganizationId(projectId: string): Promise<string>;
```

#### `recordSuiteRunItemStarted`

A scenario run of a suite set started: sent on `suite_run_processing`.

```typescript
recordSuiteRunItemStarted(input: RecordSuiteRunItemStartedCommandData): Promise<void>;
```

#### `completeSuiteRunItem`

A scenario run of a suite set finished: sent on `suite_run_processing`.

```typescript
completeSuiteRunItem(input: CompleteSuiteRunItemCommandData): Promise<void>;
```

#### `regradeSuiteRunItem`

A finished run's verdict changed after the fact; `idempotencyKey` names the change.

```typescript
regradeSuiteRunItem(input: RegradeSuiteRunItemCommandData): Promise<void>;
```

#### `getRunAttachments`

The evaluators one run carries: the test suite's, then the plan's own, an evaluator on both listed once. An archived suite or plan still answers.

```typescript
getRunAttachments(input: { projectId: string; suiteId?: string | null; planId?: string | null; }): Promise<EvaluatorAttachment[]>;
```

#### `getAttachedEvaluators`

The saved evaluators the attachments name, with their fields, by id; unknown ids left out.

```typescript
getAttachedEvaluators(input: { projectId: string; attachments: readonly Pick<EvaluatorAttachment, "evaluatorId">[]; }): Promise<Map<string, EvaluatorWithFields>>;
```

#### `assertConnectedAgentsRunnable`

Refuses a run when one of its connected agents is someone else's personal development agent, throwing `AgentOwnerOnlyError` naming the owner; no actor refuses any personal agent. Main's `assertConnectedAgentsRunnable`, which the experiment run also calls.

```typescript
assertConnectedAgentsRunnable(input: { agents: readonly ConnectedTargetAgent[]; actor: RunActor | undefined; }): Promise<void>;
```

#### `platformUrl`

The platform's own address for one suite resource, from the project's slug and the path already resolved — the three suite REST declarations are static objects with no request-scoped builder, so the app composes it.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

## REST transport

### `createRunPlansRest`

|             |                                       |
| ----------- | ------------------------------------- |
| Declared at | `src/transport/run-plans.rest.ts:167` |
| Base URL    | `/api/v1/run-plans`                   |
| Addressing  | v1-only                               |
| Credential  | project                               |

#### `GET /` · `listRunPlans`

List the project's run plans. Archived plans are left out unless includeArchived is set. Test suites are not run plans and are listed by the test suites family.

Permission `scenarios:view`. Declared at `src/transport/run-plans.rest.ts:172`.

Answers at `/api/v1/run-plans`.

```typescript
// Query: runPlanListQuerySchema, ../contract/src/suite-rest.schemas.ts:55
interface Query {
  includeArchived?: string;
}
// Response: z.array(runPlanWireSchema) (inline, src/transport/run-plans.rest.ts:175)
```

#### `POST /run` · `runRunPlan`

Run a configuration under a name. The name identifies the run plan: send a name already in use and that plan's configuration is replaced with this one, send a new name and the plan is created, send no name and one is derived from what the run covers and what it runs against.

Permission `scenarios:create`. Declared at `src/transport/run-plans.rest.ts:190`.

Answers at `/api/v1/run-plans/run`.

```typescript
type Body = z.infer<typeof runPlanRunInputSchema>; // src/rules/suite-wire-v1.rules.ts:135
type Response = z.infer<typeof runPlanRunResultSchema>; // src/rules/suite-wire-v1.rules.ts:196
```

#### `GET /:id` · `getRunPlan`

Read one run plan. An id the project does not hold, and a test suite id, both answer 404 suite_not_found.

Permission `scenarios:view`. Declared at `src/transport/run-plans.rest.ts:215`.

Answers at `/api/v1/run-plans/:id`.

```typescript
// Params: runPlanIdParamsSchema, ../contract/src/suite-rest.schemas.ts:47
interface Params {
  id: string;
}
type Response = z.infer<typeof runPlanWireSchema>; // ../contract/src/suite-rest.schemas.ts:483
```

#### `POST /:id/run` · `rerunRunPlan`

Run a plan again

Permission `scenarios:create`. Declared at `src/transport/run-plans.rest.ts:230`.

Answers at `/api/v1/run-plans/:id/run`.

```typescript
type Params = z.infer<typeof runPlanIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:47
// Body: rerunInputSchema, src/rules/suite-wire-v1.rules.ts:152
interface Body {
  idempotencyKey?: string;
  parameters?: Record<
    string,
    string | number | boolean | Record<string, BodySchema0> | BodySchema0[]
  >;
  note?: string;
  maxParallel?: number;
}
type BodySchema0 = string | number | boolean | null | BodySchema0[] | Record<string, BodySchema0>;
type Response = z.infer<typeof runPlanRunResultSchema>; // src/rules/suite-wire-v1.rules.ts:196
```

#### `DELETE /:id` · `archiveRunPlan`

Archive a run plan. The plan stops being listed and its run history is kept. The scenarios it referenced are left where they are.

Permission `scenarios:manage`. Declared at `src/transport/run-plans.rest.ts:258`.

Answers at `/api/v1/run-plans/:id`.

```typescript
type Params = z.infer<typeof runPlanIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:47
// Response: runPlanArchiveResultSchema, ../contract/src/suite-rest.schemas.ts:65
interface Response {
  id: string;
  archived: true;
}
```

### `createSuitesAliasRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/suites-alias.rest.ts:427` |
| Base URL    | `/api/suites`, twin `/api/v1/suites`     |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |
| Deprecated  | yes                                      |

#### `GET /` · `getApiSuites`

List all non-archived suites for the project. By default only custom run plans are returned; pass kind=folder for test suites.

Permission `scenarios:view`. Declared at `src/transport/suites-alias.rest.ts:433`.

Answers at `/api/suites`, `/api/v1/suites`; also, undocumented, `/api/suites/2026-08-07`, `/api/v1/suites/2026-08-07`, `/api/suites/latest`, `/api/v1/suites/latest`.

```typescript
// Query: listSuitesQuerySchema, ../contract/src/suite-rest.schemas.ts:252
interface Query {
  kind?: "custom" | "folder";
}
// Response: z.array(suiteResponseWithPlatformUrlSchema) (inline, src/transport/suites-alias.rest.ts:436)
```

#### `GET /:id` · `getApiSuitesById`

Get a suite (run plan) by its ID.

Permission `scenarios:view`. Declared at `src/transport/suites-alias.rest.ts:452`.

Answers at `/api/suites/:id`, `/api/v1/suites/:id`; also, undocumented, `/api/suites/2026-08-07/:id`, `/api/v1/suites/2026-08-07/:id`, `/api/suites/latest/:id`, `/api/v1/suites/latest/:id`.

```typescript
// Params: suiteAliasIdParamsSchema, ../contract/src/suite-rest.schemas.ts:358
interface Params {
  id: string;
}
type Response = z.infer<typeof suiteResponseWithPlatformUrlSchema>; // ../contract/src/suite-rest.schemas.ts:153
```

#### `POST /` · `postApiSuites`

Create a new suite (run plan).

Permission `scenarios:create`. Declared at `src/transport/suites-alias.rest.ts:473`.

Answers at `/api/suites`, `/api/v1/suites`; also, undocumented, `/api/suites/2026-08-07`, `/api/v1/suites/2026-08-07`, `/api/suites/latest`, `/api/v1/suites/latest`.

```typescript
type Body = z.infer<typeof createSuiteInputSchema>; // ../contract/src/suite-rest.schemas.ts:241
type Response = z.infer<typeof suiteResponseWithPlatformUrlSchema>; // ../contract/src/suite-rest.schemas.ts:153
```

#### `PATCH /:id` · `patchApiSuitesById`

Update a suite (run plan).

Permission `scenarios:update`. Declared at `src/transport/suites-alias.rest.ts:493`.

Answers at `/api/suites/:id`, `/api/v1/suites/:id`; also, undocumented, `/api/suites/2026-08-07/:id`, `/api/v1/suites/2026-08-07/:id`, `/api/suites/latest/:id`, `/api/v1/suites/latest/:id`.

```typescript
type Params = z.infer<typeof suiteAliasIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:358
type Body = z.infer<typeof updateSuiteInputSchema>; // ../contract/src/suite-rest.schemas.ts:264
type Response = z.infer<typeof suiteResponseWithPlatformUrlSchema>; // ../contract/src/suite-rest.schemas.ts:153
```

#### `POST /:id/duplicate` · `postApiSuitesByIdDuplicate`

Duplicate a suite (run plan).

Permission `scenarios:create`. Declared at `src/transport/suites-alias.rest.ts:513`.

Answers at `/api/suites/:id/duplicate`, `/api/v1/suites/:id/duplicate`; also, undocumented, `/api/suites/2026-08-07/:id/duplicate`, `/api/v1/suites/2026-08-07/:id/duplicate`, `/api/suites/latest/:id/duplicate`, `/api/v1/suites/latest/:id/duplicate`.

```typescript
type Params = z.infer<typeof suiteAliasIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:358
// Body: duplicateSuiteBodySchema, ../contract/src/suite-rest.schemas.ts:366
type Body = Record<string, unknown>;
type Response = z.infer<typeof suiteResponseWithPlatformUrlSchema>; // ../contract/src/suite-rest.schemas.ts:153
```

#### `POST /:id/run` · `postApiSuitesByIdRun`

Trigger a suite run. Schedules scenario executions for all active scenarios x targets x repeatCount. When the id names a test suite, the targets, the repeat count and the models are read from the body.

Permission `scenarios:create`. Declared at `src/transport/suites-alias.rest.ts:535`.

Answers at `/api/suites/:id/run`, `/api/v1/suites/:id/run`; also, undocumented, `/api/suites/2026-08-07/:id/run`, `/api/v1/suites/2026-08-07/:id/run`, `/api/suites/latest/:id/run`, `/api/v1/suites/latest/:id/run`.

```typescript
type Params = z.infer<typeof suiteAliasIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:358
type Body = z.infer<typeof runSuiteInputSchema>; // ../contract/src/suite-rest.schemas.ts:324
type Response = z.infer<typeof suiteRunResultSchema>; // ../contract/src/suite-rest.schemas.ts:351
```

#### `DELETE /:id` · `deleteApiSuitesById`

Archive (soft-delete) a suite. Archiving a test suite also archives every scenario filed in it, in one transaction.

Permission `scenarios:manage`. Declared at `src/transport/suites-alias.rest.ts:563`.

Answers at `/api/suites/:id`, `/api/v1/suites/:id`; also, undocumented, `/api/suites/2026-08-07/:id`, `/api/v1/suites/2026-08-07/:id`, `/api/suites/latest/:id`, `/api/v1/suites/latest/:id`.

```typescript
type Params = z.infer<typeof suiteAliasIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:358
// Response: archivedSuiteSchema, ../contract/src/suite-rest.schemas.ts:369
interface Response {
  id: string;
  archived: boolean;
}
```

### `createTestSuitesRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/test-suites.rest.ts:233` |
| Base URL    | `/api/v1/test-suites`                   |
| Addressing  | v1-only                                 |
| Credential  | project                                 |

#### `GET /` · `listTestSuites`

List the project's test suites. Archived suites are left out unless includeArchived is set. Run plans are not test suites and are listed by the run plans family.

Permission `scenarios:view`. Declared at `src/transport/test-suites.rest.ts:238`.

Answers at `/api/v1/test-suites`.

```typescript
// Query: testSuiteListQuerySchema, ../contract/src/suite-rest.schemas.ts:83
interface Query {
  includeArchived?: string;
}
// Response: z.array(testSuiteWireSchema) (inline, src/transport/test-suites.rest.ts:241)
```

#### `POST /` · `createTestSuite`

Create a test suite. It starts empty: scenarios join it by being filed into it, and the targets a run goes against are sent with the run. It may declare fields and attach evaluators from the start.

Permission `scenarios:create`. Declared at `src/transport/test-suites.rest.ts:254`.

Answers at `/api/v1/test-suites`.

```typescript
type Body = z.infer<typeof testSuiteCreateInputSchema>; // src/rules/suite-wire-v1.rules.ts:282
type Response = z.infer<typeof testSuiteWireSchema>; // src/rules/suite-wire-v1.rules.ts:237
```

#### `GET /templates` · `listSuiteTemplates`

List suite templates

Permission `scenarios:view`. Declared at `src/transport/test-suites.rest.ts:280`.

Answers at `/api/v1/test-suites/templates`.

```typescript
// Response: z.array(suiteTemplateSchema) (inline, src/transport/test-suites.rest.ts:282)
```

#### `POST /templates/:templateId/apply` · `applySuiteTemplate`

Apply a suite template

Permission `scenarios:manage`. Declared at `src/transport/test-suites.rest.ts:291`.

Answers at `/api/v1/test-suites/templates/:templateId/apply`.

```typescript
// Params: suiteTemplateIdParamsSchema, ../contract/src/suite.ts:520
interface Params {
  templateId: string;
}
// Body: applySuiteTemplateBodySchema, ../contract/src/suite.ts:530
interface Body {
  fit: {
    agentName: string;
    tools?: string[];
    mustNever?: string[];
  };
  name?: string;
}
// Response: appliedSuiteTemplateSchema, ../contract/src/suite.ts:509
interface Response {
  suiteId: string;
  slug: string;
  name: string;
  scenarioIds: string[];
}
```

#### `GET /:id` · `getTestSuite`

Read one test suite

Permission `scenarios:view`. Declared at `src/transport/test-suites.rest.ts:327`.

Answers at `/api/v1/test-suites/:id`.

```typescript
// Params: testSuiteIdParamsSchema, ../contract/src/suite-rest.schemas.ts:72
interface Params {
  id: string;
}
type Response = z.infer<typeof testSuiteDetailWireSchema>; // src/rules/suite-wire-v1.rules.ts:270
```

#### `PATCH /:id` · `updateTestSuite`

Edit a test suite: its name, the fields it declares, the evaluators attached to it. Send only what changes. The slug is kept on a rename, so links and run history stay where they are.

Permission `scenarios:update`. Declared at `src/transport/test-suites.rest.ts:348`.

Answers at `/api/v1/test-suites/:id`.

```typescript
type Params = z.infer<typeof testSuiteIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:72
type Body = z.infer<typeof testSuiteUpdateInputSchema>; // src/rules/suite-wire-v1.rules.ts:293
type Response = z.infer<typeof testSuiteWireSchema>; // src/rules/suite-wire-v1.rules.ts:237
```

#### `DELETE /:id` · `archiveTestSuite`

Archive a test suite. The scenarios filed in it are archived with it, in one step, because the suite is where they live.

Permission `scenarios:manage`. Declared at `src/transport/test-suites.rest.ts:371`.

Answers at `/api/v1/test-suites/:id`.

```typescript
type Params = z.infer<typeof testSuiteIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:72
// Response: testSuiteArchiveResultSchema, ../contract/src/suite-rest.schemas.ts:93
interface Response {
  id: string;
  archived: true;
}
```

#### `POST /:id/run` · `runTestSuite`

Run a test suite

Permission `scenarios:create`. Declared at `src/transport/test-suites.rest.ts:395`.

Answers at `/api/v1/test-suites/:id/run`.

```typescript
type Params = z.infer<typeof testSuiteIdParamsSchema>; // ../contract/src/suite-rest.schemas.ts:72
type Body = z.infer<typeof testSuiteRunInputSchema>; // src/rules/suite-wire-v1.rules.ts:155
type Response = z.infer<typeof runPlanRunResultSchema>; // src/rules/suite-wire-v1.rules.ts:196
```

## tRPC transport

### `suites`

Contract `../contract/src/suite.trpc.ts:47`, router `src/transport/suite.trpc.ts:15`.

| Procedure                     | Kind     | Gate                          | Input                               | Output                               |
| ----------------------------- | -------- | ----------------------------- | ----------------------------------- | ------------------------------------ |
| `suites.create`               | mutation | Permission `scenarios:manage` | `createSuiteTrpcInputSchema`        | `suiteSchema`                        |
| `suites.getAll`               | query    | Permission `scenarios:view`   | `listSuitesTrpcInputSchema`         | inline                               |
| `suites.getById`              | query    | Permission `scenarios:view`   | `suiteTrpcIdInputSchema`            | `suiteOrTestSuiteSchema`             |
| `suites.update`               | mutation | Permission `scenarios:manage` | `updateSuiteTrpcInputSchema`        | `suiteOrTestSuiteSchema`             |
| `suites.duplicate`            | mutation | Permission `scenarios:manage` | `suiteTrpcIdInputSchema`            | `suiteSchema`                        |
| `suites.archive`              | mutation | Permission `scenarios:manage` | `suiteTrpcIdInputSchema`            | `suiteSchema`                        |
| `suites.resolveArchivedNames` | query    | Permission `scenarios:view`   | `suiteArchivedNamesTrpcInputSchema` | `suiteArchivedNamesSchema`           |
| `suites.run`                  | mutation | Permission `scenarios:manage` | `runSuiteTrpcInputSchema`           | `suiteRunReceiptSchema`              |
| `suites.runPlan`              | mutation | Permission `scenarios:manage` | `runPlanTrpcInputSchema`            | `suiteRunPlanReceiptSchema`          |
| `suites.runAll`               | mutation | Permission `scenarios:manage` | `runAllSuitesTrpcInputSchema`       | `suiteRunAllReceiptSchema`           |
| `suites.cancelRun`            | mutation | Permission `scenarios:manage` | `cancelSuiteRunTrpcInputSchema`     | `scenarioCancelBatchRunResultSchema` |
| `suites.getHeldBackRuns`      | query    | Permission `scenarios:view`   | `heldBackRunsTrpcInputSchema`       | inline                               |
| `suites.getSummaries`         | query    | Permission `scenarios:view`   | `suiteSummariesTrpcInputSchema`     | inline                               |

```typescript
// suites.create
type Input = z.infer<typeof createSuiteTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:93
type Output = z.infer<typeof suiteSchema>; // ../contract/src/suite.ts:162

// suites.getAll
// Input: listSuitesTrpcInputSchema, ../contract/src/suite-trpc.schemas.ts:179
interface Input {
  projectId: string;
  kinds?: ("test_suite" | "run_plan")[];
}
// Output: suiteOrTestSuiteSchema.array() (inline, ../contract/src/suite.trpc.ts:56)

// suites.getById
// Input: suiteTrpcIdInputSchema, ../contract/src/suite-trpc.schemas.ts:41
interface Input {
  projectId: string;
  id: string;
}
type Output = z.infer<typeof suiteOrTestSuiteSchema>; // ../contract/src/suite-trpc.schemas.ts:245

// suites.update
type Input = z.infer<typeof updateSuiteTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:113
type Output = z.infer<typeof suiteOrTestSuiteSchema>; // ../contract/src/suite-trpc.schemas.ts:245

// suites.duplicate
type Input = z.infer<typeof suiteTrpcIdInputSchema>; // ../contract/src/suite-trpc.schemas.ts:41
type Output = z.infer<typeof suiteSchema>; // ../contract/src/suite.ts:162

// suites.archive
type Input = z.infer<typeof suiteTrpcIdInputSchema>; // ../contract/src/suite-trpc.schemas.ts:41
type Output = z.infer<typeof suiteSchema>; // ../contract/src/suite.ts:162

// suites.resolveArchivedNames
type Input = z.infer<typeof suiteArchivedNamesTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:190
// Output: suiteArchivedNamesSchema, ../contract/src/suite-trpc.schemas.ts:257
interface Output {
  scenarios: Record<string, string>;
  targets: Record<string, string>;
}

// suites.run
type Input = z.infer<typeof runSuiteTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:143
type Output = z.infer<typeof suiteRunReceiptSchema>; // ../contract/src/suite-trpc.schemas.ts:279

// suites.runPlan
type Input = z.infer<typeof runPlanTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:157
type Output = z.infer<typeof suiteRunPlanReceiptSchema>; // ../contract/src/suite-trpc.schemas.ts:303

// suites.runAll
type Input = z.infer<typeof runAllSuitesTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:169
type Output = z.infer<typeof suiteRunAllReceiptSchema>; // ../contract/src/suite-trpc.schemas.ts:290

// suites.cancelRun
// Input: cancelSuiteRunTrpcInputSchema, ../contract/src/suite-trpc.schemas.ts:318
interface Input {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
}
// Output: scenarioCancelBatchRunResultSchema, ../../scenario/contract/src/scenario.responses.ts:60
interface Output {
  cancelledCount: number;
  skippedCount: number;
}

// suites.getHeldBackRuns
// Input: heldBackRunsTrpcInputSchema, ../contract/src/suite-trpc.schemas.ts:337
interface Input {
  projectId: string;
  scenarioSetId: string;
  batchRunIds?: string[];
}
// Output: inline, ../contract/src/suite.trpc.ts:121
type Output = {
  batchRunId: string;
  scenarioRunId: string;
  scenarioId: string;
  name?: string;
  targetType: string;
  targetReferenceId: string;
  closedStatus?: string;
}[];

// suites.getSummaries
// Input: suiteSummariesTrpcInputSchema, ../contract/src/suite-trpc.schemas.ts:201
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
}
// Output: inline, ../contract/src/suite.trpc.ts:132
type Output = Record<
  string,
  {
    passedCount: number;
    failedCount: number;
    totalCount: number;
    lastRunTimestamp: number | null;
  }
>;
```

### `suites.testSuites`

Contract `../contract/src/suite.trpc.ts:140`, router `src/transport/test-suite.trpc.ts:12`.

| Procedure                         | Kind     | Gate                          | Input                               | Output                       |
| --------------------------------- | -------- | ----------------------------- | ----------------------------------- | ---------------------------- |
| `suites.testSuites.create`        | mutation | Permission `scenarios:manage` | `createTestSuiteTrpcInputSchema`    | `scenarioTestSuiteSchema`    |
| `suites.testSuites.getAll`        | query    | Permission `scenarios:view`   | `suiteProjectInputSchema`           | inline                       |
| `suites.testSuites.rename`        | mutation | Permission `scenarios:manage` | `renameTestSuiteTrpcInputSchema`    | `scenarioTestSuiteSchema`    |
| `suites.testSuites.update`        | mutation | Permission `scenarios:manage` | `updateTestSuiteTrpcInputSchema`    | `scenarioTestSuiteSchema`    |
| `suites.testSuites.archive`       | mutation | Permission `scenarios:manage` | `testSuiteTrpcIdInputSchema`        | `scenarioTestSuiteSchema`    |
| `suites.testSuites.listTemplates` | query    | Permission `scenarios:view`   | `suiteProjectInputSchema`           | inline                       |
| `suites.testSuites.applyTemplate` | mutation | Permission `scenarios:manage` | `applySuiteTemplateTrpcInputSchema` | `appliedSuiteTemplateSchema` |

```typescript
// suites.testSuites.create
type Input = z.infer<typeof createTestSuiteTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:213
type Output = z.infer<typeof scenarioTestSuiteSchema>; // ../../scenario/contract/src/scenario.ts:237

// suites.testSuites.getAll
// Input: suiteProjectInputSchema, ../contract/src/suite-trpc.schemas.ts:36
interface Input {
  projectId: string;
}
// Output: scenarioTestSuiteSchema.array() (inline, ../contract/src/suite.trpc.ts:148)

// suites.testSuites.rename
// Input: renameTestSuiteTrpcInputSchema, ../contract/src/suite-trpc.schemas.ts:223
interface Input {
  projectId: string;
  testSuiteId: string;
  name: string;
}
type Output = z.infer<typeof scenarioTestSuiteSchema>; // ../../scenario/contract/src/scenario.ts:237

// suites.testSuites.update
type Input = z.infer<typeof updateTestSuiteTrpcInputSchema>; // ../contract/src/suite-trpc.schemas.ts:236
type Output = z.infer<typeof scenarioTestSuiteSchema>; // ../../scenario/contract/src/scenario.ts:237

// suites.testSuites.archive
// Input: testSuiteTrpcIdInputSchema, ../contract/src/suite-trpc.schemas.ts:48
interface Input {
  projectId: string;
  testSuiteId: string;
}
type Output = z.infer<typeof scenarioTestSuiteSchema>; // ../../scenario/contract/src/scenario.ts:237

// suites.testSuites.listTemplates
type Input = z.infer<typeof suiteProjectInputSchema>; // ../contract/src/suite-trpc.schemas.ts:36
// Output: suiteTemplateSchema.array() (inline, ../contract/src/suite.trpc.ts:165)

// suites.testSuites.applyTemplate
// Input: applySuiteTemplateTrpcInputSchema, ../contract/src/suite.ts:493
interface Input {
  templateId: string;
  fit: {
    agentName: string;
    tools?: string[];
    mustNever?: string[];
  };
  name?: string;
  projectId: string;
}
type Output = z.infer<typeof appliedSuiteTemplateSchema>; // ../contract/src/suite.ts:509
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `suite_run_processing` (aggregate `suite_run`)

Declared at `src/eventing/suite-run-processing.pipeline.ts:116`. Events: `SuiteRunStartedEventSchema`, `SuiteRunItemStartedEventSchema`, `SuiteRunItemCompletedEventSchema`, `SuiteRunItemRegradedEventSchema`, `SuiteRunItemTeardownRecordedEventSchema`, `SuiteRunCancelRequestedEventSchema`.

| Kind                       | Name                                                                            | Handles                                                                      | Declared at                                         |
| -------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------- |
| command                    | `startSuiteRun`                                                                 | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:143` |
| command                    | `recordSuiteRunItemStarted`                                                     | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:149` |
| command                    | `completeSuiteRunItem`                                                          | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:155` |
| command                    | `regradeSuiteRunItem`                                                           | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:161` |
| command                    | `recordSuiteRunItemTeardown`                                                    | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:167` |
| command                    | `cancelSuiteRun`                                                                | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:173` |
| process manager            | `suiteRunMaxParallel`                                                           | intents `closeRun`, `queueRun` (outbox)                                      | `src/eventing/suite-run-processing.pipeline.ts:135` |
| peer subscriber            | `scenarioRunStarted`                                                            | `lw.simulation_run.started` from [scenario](../../scenario/README.md)        | `src/eventing/suite-run-processing.pipeline.ts:179` |
| peer subscriber            | `scenarioRunFinished`                                                           | `lw.simulation_run.finished` from [scenario](../../scenario/README.md)       | `src/eventing/suite-run-processing.pipeline.ts:185` |
| peer subscriber            | `scenarioRunEvaluated`                                                          | `lw.simulation_run.evaluated` from [scenario](../../scenario/README.md)      | `src/eventing/suite-run-processing.pipeline.ts:191` |
| peer subscriber            | `scenarioRunHooksRecorded`                                                      | `lw.simulation_run.hooks_recorded` from [scenario](../../scenario/README.md) | `src/eventing/suite-run-processing.pipeline.ts:197` |
| ClickHouse fold projection | `≈ SuiteRunStateFoldProjection.create({ store: deps.suiteRunStateFoldStore, })` | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:130` |
| lane aliases               | `≈ MAIN_SUITE_RUN_SYNC_ALIASES`                                                 | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:208` |
| retention                  | `≈ deps.retention`                                                              | –                                                                            | `src/eventing/suite-run-processing.pipeline.ts:209` |

## Configuration

| Kind   | Leaf                  | Environment variable               | Declared at                         |
| ------ | --------------------- | ---------------------------------- | ----------------------------------- |
| config | `foldCacheTtlSeconds` | `LANGWATCH_FOLD_CACHE_TTL_SECONDS` | `../contract/src/suite.config.ts:5` |
| config | `publicBaseUrl`       | `BASE_HOST`                        | `../contract/src/suite.config.ts:6` |

<!-- readme:generated:end -->
