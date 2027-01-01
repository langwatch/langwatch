# @langwatch/evaluator-process

The server half of [evaluator](../README.md). Evaluators: their definitions, and executing them as code or native checks with the settings a run resolves.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("evaluator").withRepositories(evaluatorRepositories).withChannels(evaluatorChannels).withApi(EvaluatorModule).withTransports(…, evaluatorTrpcTransport).provideMiddlewareContext(…).withEventing(evaluatorLifecycleEventing).withEventing(evaluatorWorkflowArchiveCascadeEventing).withMigrations(…)`, `src/evaluator.module.ts:20`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`EvaluatorApi`)

Peers call these through the token, declared at `../contract/src/evaluator.api.ts:188`; nothing else in this package is public.

#### `executeCode`

Runs a code evaluator's program in the process's own code sandbox.

```typescript
executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult>;
```

#### `executeNative`

Runs a native evaluator. An exact check the code engine cannot run here answers an error of type `EXACT_CHECK_ENGINE_UNAVAILABLE`. Callers check the result's status, since a program that raises answers an error, and handle a throw, since an engine that gives no answer throws.

```typescript
executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult>;
```

#### `augmentResult`

Reshapes a native evaluator's raw result onto mapped data and dropped categories.

```typescript
augmentResult(input: EvaluatorResultAugmentationInput): SingleEvaluationResult;
```

#### `resolveForExecution`

Resolves an evaluator by id or slug into what running it needs.

```typescript
resolveForExecution(input: EvaluatorIdOrSlugInput): Promise<ResolvedEvaluatorExecution>;
```

#### `countByModel`

Unarchived evaluators saved on any of the models, across every project (staff reads).

```typescript
countByModel(input: { models: readonly string[] }): Promise<EvaluatorModelCount[]>;
```

#### `findModelUses`

Evaluators saved on any of the models, across every project (staff reads). Archived ones are included, because an online evaluation or a guardrail still on one runs it.

```typescript
findModelUses(input: { models: readonly string[] }): Promise<EvaluatorModelUse[]>;
```

#### `findPinnedWorkflowVersionIds`

Workflow versions unarchived evaluators are pinned to, across every project (staff reads).

```typescript
findPinnedWorkflowVersionIds(): Promise<string[]>;
```

#### `findPromptConditions`

Judges whose prompt or messages hold `{% %}` tags, in every project (staff reads), in the store's id order: every one, or the first `limit` after `afterEvaluatorId`.

```typescript
findPromptConditions(input: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]>;
```

#### `getAll`

Every evaluator in the project.

```typescript
getAll(input: { projectId: string }): Promise<Evaluator[]>;
```

#### `getAllWithFields`

Every evaluator in the project, with its computed input and output fields.

```typescript
getAllWithFields(input: { projectId: string }): Promise<EvaluatorWithFields[]>;
```

#### `getById`

One evaluator, at the latest version unless a label or a version is asked for; `id` also takes the `id:label` address. Throws `EvaluatorNotFoundError` when the project has none.

```typescript
getById(input: EvaluatorScope & EvaluatorVersionSelector): Promise<Evaluator>;
```

#### `findById`

One evaluator, or `undefined` when the project has none.

```typescript
findById(input: EvaluatorScope): Promise<Evaluator | undefined>;
```

#### `findByIdWithFields`

One evaluator with its computed fields, or `undefined`.

```typescript
findByIdWithFields(input: EvaluatorScope): Promise<EvaluatorWithFields | undefined>;
```

#### `findBySlug`

One evaluator by its project-unique slug, or `undefined`.

```typescript
findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined>;
```

#### `getBySlug`

Evaluator by project-unique slug; throws `EvaluatorNotFoundError` if none match.

```typescript
getBySlug(input: { slug: string; projectId: string }): Promise<Evaluator>;
```

#### `findByIdOrSlugWithFields`

One evaluator the way the public API addresses it: by id, failing that by slug.

```typescript
findByIdOrSlugWithFields(input: { idOrSlug: string; projectId: string; } & EvaluatorVersionSelector): Promise<EvaluatorWithFields | undefined>;
```

#### `listByWorkflow`

The evaluator already assigned to this workflow, if there is one.

```typescript
listByWorkflow(input: { workflowId: string; projectId: string }): Promise<Evaluator[]>;
```

#### `getWorkflowFields`

The entry-node fields a workflow evaluator maps trace data onto.

```typescript
getWorkflowFields(input: EvaluatorScope): Promise<EvaluatorWorkflowFields>;
```

#### `getRelatedEntities`

The workflow a cascade archive would take with the evaluator.

```typescript
getRelatedEntities(input: EvaluatorScope): Promise<EvaluatorRelatedEntities>;
```

#### `getCopies`

The replicas of this evaluator the caller may read.

```typescript
getCopies(input: EvaluatorLineageScope & { actorId: string }): Promise<EvaluatorCopy[]>;
```

#### `getCopySource`

A copy and the evaluator it was copied from.

```typescript
getCopySource(input: EvaluatorLineageScope): Promise<{ copy: Evaluator; source: Evaluator }>;
```

#### `getHistory`

Recent audit-log history for one evaluator.

```typescript
getHistory(input: EvaluatorLineageScope): Promise<EvaluatorHistoryEntry[]>;
```

#### `create`

Creates an evaluator, refusing a code evaluator that carries no program. The plan's evaluator cap applies to every caller but `system`.

```typescript
create(input: EvaluatorCreateInput): Promise<Evaluator>;
```

#### `getCreationAllowance`

What the plan says about creating one more evaluator, before `create` refuses it.

```typescript
getCreationAllowance(input: { projectId: string }): Promise<EvaluatorCreationAllowance>;
```

#### `listTemplates`

Every shipped evaluator template in gallery order (ADR-265); none with the editor flag off.

```typescript
listTemplates(input: { projectId: string }): Promise<EvaluatorTemplate[]>;
```

#### `getTemplate`

One shipped template.

```typescript
getTemplate(input: { templateId: string }): Promise<EvaluatorTemplate>;
```

#### `proposeTemplate`

An evaluation Langy proposes from a plain description, for the editor to open unsaved.

```typescript
proposeTemplate(input: EvaluatorProposalInput): Promise<EvaluatorProposal>;
```

#### `createWithResolvedDefaults`

Creates any kind of evaluator for the public API; a built-in one runs on the project's resolved default and embeddings models.

```typescript
createWithResolvedDefaults(input: { projectId: string; name: string; type?: "evaluator" | "code" | "workflow"; config: EvaluatorConfig; workflowId?: string; id?: string; failOn?: readonly string[]; decisionAsks?: DecisionAsks; caller?: EvaluatorCaller; }): Promise<Evaluator>;
```

#### `createWithDefaults`

Creates an evaluator against models already resolved by the caller.

```typescript
createWithDefaults(input: EvaluatorCreateInput): Promise<Evaluator>;
```

#### `update`

Updates an evaluator, refusing a code evaluator that carries no program.

```typescript
update(input: EvaluatorUpdateInput): Promise<Evaluator>;
```

#### `checkUpdate`

Refuses what `update` would refuse, but for the PII price, and writes nothing.

```typescript
checkUpdate(input: EvaluatorUpdateInput): Promise<void>;
```

#### `previewUpdate`

What {@link update} would let the online evaluations that are on cost, refused as it is.

```typescript
previewUpdate(input: EvaluatorUpdateInput): Promise<EvaluatorSpendingPreview>;
```

#### `useWorkflowVersion`

Pins a workflow evaluator to the version its workflow publishes now (`workflowVersionId` names it), as a new evaluator version; a later publish leaves it there (ADR-269). Refused when the workflow publishes none, or another version than the one named.

```typescript
useWorkflowVersion(input: EvaluatorScope & { workflowVersionId?: string; caller?: EvaluatorCaller }): Promise<Evaluator>;
```

#### `followLatestWorkflowVersion`

Unpins a workflow evaluator: it follows each version its workflow publishes (ADR-269).

```typescript
followLatestWorkflowVersion(input: EvaluatorScope & { caller?: EvaluatorCaller }): Promise<Evaluator>;
```

#### `assertWorkflowPublishable`

Asked by workflow before it publishes a version, which every evaluator with no pin then runs.

```typescript
assertWorkflowPublishable(input: EvaluatorWorkflowPublish): Promise<void>;
```

#### `assertWorkflowUnpublishable`

Asked by workflow before it withdraws its published version: then no run of it is answered, so an evaluator on it stops too, pinned or not.

```typescript
assertWorkflowUnpublishable(input: Omit<EvaluatorWorkflowPublish, "workflowVersionId">): Promise<void>;
```

#### `resolveWorkflowVersion`

The workflow version a run of `workflowId` as an evaluator uses: the one `evaluatorId` (else the evaluator found by its workflow) recorded at `version` (the latest when absent), read only when that version ran `workflowId`. `published` when none is recorded.

```typescript
resolveWorkflowVersion(input: { projectId: string; workflowId: string; evaluatorId?: string; version?: number | null; }): Promise<EvaluatorWorkflowRun>;
```

#### `addJudgeExample`

Keeps a corrected result on the judge as an example it reads before judging, as a new version (ADR-283); the same correction replaces its own. Refused for no judge, or past the limit.

```typescript
addJudgeExample(input: EvaluatorLineageScope & { example: JudgeExample; caller: EvaluatorCaller }): Promise<JudgeExamplesHeld>;
```

#### `followJudgeExample`

Brings every judge of the project holding the correction's example in line with it, each as one new version: the answer and note it has now, or no example where it has none or the judge cannot give it. A judge that holds none is left as it is.

```typescript
followJudgeExample(input: { projectId: string; annotationId: string; correction: Pick<JudgeExample, "expected" | "note"> | null; caller: EvaluatorCaller; }): Promise<void>;
```

#### `removeJudgeExample`

Takes the example made from this correction off the judge, as a new version.

```typescript
removeJudgeExample(input: EvaluatorLineageScope & { annotationId: string; caller: EvaluatorCaller }): Promise<JudgeExamplesHeld>;
```

#### `archive`

Soft-deletes an evaluator; a labelled one needs `evaluators:deploy` of `caller`.

```typescript
archive(input: EvaluatorScope & { caller?: EvaluatorCaller }): Promise<Evaluator>;
```

#### `cascadeArchive`

Archives the evaluator and its workflow, and records `lw.evaluator.deleted`.

```typescript
cascadeArchive(input: EvaluatorScope & { caller?: EvaluatorCaller }): Promise<EvaluatorCascadeArchive>;
```

#### `listVersions`

Every version of the evaluator, newest first, with the labels on each.

```typescript
listVersions(input: EvaluatorLineageScope): Promise<EvaluatorVersions>;
```

#### `findRetiredTypes`

The retired type the upgrade moved this evaluator's judge from (ADR-286), at `version` or the latest; a copy answers for its source. None when it was never moved. With `question`, none either unless the upgrade wrote that very question.

```typescript
findRetiredTypes(input: EvaluatorLineageScope & { version?: number | null | undefined; question?: string | undefined; }): Promise<string[]>;
```

#### `restoreVersion`

Saves a whole older version as the latest one, unless the evaluator already is that one.

```typescript
restoreVersion(input: RestoreEvaluatorVersionInput & { caller?: EvaluatorCaller }): Promise<EvaluatorVersionRestore>;
```

#### `previewRestore`

What {@link restoreVersion} would let the online evaluations that are on cost.

```typescript
previewRestore(input: RestoreEvaluatorVersionInput): Promise<EvaluatorSpendingPreview>;
```

#### `assignLabel`

Points a deploy label at one of the evaluator's versions.

```typescript
assignLabel(input: AssignEvaluatorLabelInput & { caller?: EvaluatorCaller }): Promise<EvaluatorLabel>;
```

#### `previewLabel`

What {@link assignLabel} would move the online evaluations that run this label to.

```typescript
previewLabel(input: AssignEvaluatorLabelInput): Promise<EvaluatorSpendingPreview>;
```

#### `removeLabel`

```typescript
removeLabel(input: RemoveEvaluatorLabelInput): Promise<void>;
```

#### `atLabelOrLatest`

The evaluator at a label, or the latest when no label is given or it points nowhere (a monitor's pin). `version` names the version it reads; null when the evaluator has none.

```typescript
atLabelOrLatest(input: { evaluator: Evaluator; label: string | null }): Promise<Evaluator>;
```

#### `describeFields`

The evaluator as given, at the version it holds, with the variables that version reads.

```typescript
describeFields(input: { evaluator: Evaluator }): Promise<EvaluatorWithFields>;
```

#### `copy`

Replicates the evaluator, and the workflow backing it, into another project.

```typescript
copy(input: { evaluatorId: string; projectId: string; sourceProjectId: string; newEvaluatorId: string; actorId: string; /** * Copying a library evaluator counts against the plan's evaluator cap; an * online evaluation's copy brings its evaluator along uncapped, so it passes false. */ shouldCheckEvaluatorCap?: boolean; }): Promise<Evaluator>;
```

#### `pushToCopies`

Pushes the source evaluator's config onto the replicas the caller may write.

```typescript
pushToCopies(input: EvaluatorLineageScope & { copyIds?: string[]; actorId: string }): Promise<EvaluatorPushToCopiesResult>;
```

#### `syncFromSource`

Pulls a copy back into line with the evaluator it came from.

```typescript
syncFromSource(input: EvaluatorLineageScope & { actorId: string }): Promise<EvaluatorSyncFromSourceResult>;
```

#### `platformUrl`

The platform's own address for one evaluator resource, from the project's slug and an already-resolved path. The REST declaration is static with no request-scoped builder, so the app composes the link.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

#### `findTraceIdsPassingPreconditions`

The ids of the traces a check would run on: its required fields present and every precondition passing. `preconditions` is parsed here, as the caller cannot name its schema.

```typescript
findTraceIdsPassingPreconditions(input: { evaluatorType: string; preconditions: unknown; traces: readonly Trace[]; }): Promise<string[]>;
```

#### `moveToEngines`

Moves the project's langevals-run evaluators onto LangWatch engines, one system version each, the latest version's labels following it; level-triggered, so a re-run moves nothing. System-only: no route exposes it. Dry run writes nothing.

```typescript
moveToEngines(input: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveReport>;
```

#### `detectedPiiBeforePayer`

Whether a version saved before PII checks needed a payer already detects PII. Saving it again keeps the answer; a copy is a new evaluator, and so is one that turned into a PII check later.

```typescript
detectedPiiBeforePayer(input: EvaluatorLineageScope): Promise<boolean>;
```

## REST transport

### `createEvaluatorRest`

|             |                                              |
| ----------- | -------------------------------------------- |
| Declared at | `src/transport/evaluator.rest.ts:314`        |
| Base URL    | `/api/evaluators`, twin `/api/v1/evaluators` |
| Addressing  | dated                                        |
| Credential  | project                                      |
| Versions    | `2026-08-07`                                 |

#### `GET /` · `getApiEvaluators`

Get all evaluators for a project

Permission `evaluations:view`. Declared at `src/transport/evaluator.rest.ts:318`.

Answers at `/api/evaluators`, `/api/v1/evaluators`; also, undocumented, `/api/evaluators/2026-08-07`, `/api/v1/evaluators/2026-08-07`, `/api/evaluators/latest`, `/api/v1/evaluators/latest`.

```typescript
// Response: z.array(evaluatorWireSchema) (inline, src/transport/evaluator.rest.ts:320)
```

#### `GET /templates` · `getApiEvaluatorsTemplates`

List evaluator templates

Permission `evaluations:view`. Declared at `src/transport/evaluator.rest.ts:332`.

Answers at `/api/evaluators/templates`, `/api/v1/evaluators/templates`; also, undocumented, `/api/evaluators/2026-08-07/templates`, `/api/v1/evaluators/2026-08-07/templates`, `/api/evaluators/latest/templates`, `/api/v1/evaluators/latest/templates`.

```typescript
// Response: z.array(evaluatorTemplateSchema) (inline, src/transport/evaluator.rest.ts:334)
```

#### `GET /:idOrSlug` · `getApiEvaluatorsByIdOrSlug`

Get a specific evaluator by ID or slug, at the latest version unless `label` or `version` is given. The address also takes a suffix: `toxicity:production`, `toxicity:2` or `toxicity:latest`.

Permission `evaluations:view`. Declared at `src/transport/evaluator.rest.ts:342`.

Answers at `/api/evaluators/:idOrSlug`, `/api/v1/evaluators/:idOrSlug`; also, undocumented, `/api/evaluators/2026-08-07/:idOrSlug`, `/api/v1/evaluators/2026-08-07/:idOrSlug`, `/api/evaluators/latest/:idOrSlug`, `/api/v1/evaluators/latest/:idOrSlug`.

```typescript
// Params: evaluatorIdOrSlugParamsSchema, ../contract/src/evaluator-rest.schemas.ts:93
interface Params {
  idOrSlug: string;
}
// Query: evaluatorRestGetQuerySchema, ../contract/src/evaluator-rest.schemas.ts:301
interface Query {
  label?: string;
  version?: number;
}
type Response = z.infer<typeof evaluatorWireSchema>; // ../contract/src/evaluator-rest.schemas.ts:78
```

#### `POST /` · `postApiEvaluators`

Create a new evaluator: a built-in one, a custom code evaluator (`type: "code"`) or one that wraps a workflow (`type: "workflow"`)

Permission `evaluations:create`. Credential `project`. Declared at `src/transport/evaluator.rest.ts:371`.

Answers at `/api/evaluators`, `/api/v1/evaluators`; also, undocumented, `/api/evaluators/2026-08-07`, `/api/v1/evaluators/2026-08-07`, `/api/evaluators/latest`, `/api/v1/evaluators/latest`.

```typescript
type Body = z.infer<typeof createEvaluatorInputSchema>; // ../contract/src/evaluator-rest.schemas.ts:252
type Response = z.infer<typeof evaluatorWireSchema>; // ../contract/src/evaluator-rest.schemas.ts:78
```

#### `PUT /:id` · `putApiEvaluatorsById`

Update an existing evaluator

Permission `evaluations:update`. Credential `project`. Declared at `src/transport/evaluator.rest.ts:396`.

Answers at `/api/evaluators/:id`, `/api/v1/evaluators/:id`; also, undocumented, `/api/evaluators/2026-08-07/:id`, `/api/v1/evaluators/2026-08-07/:id`, `/api/evaluators/latest/:id`, `/api/v1/evaluators/latest/:id`.

```typescript
// Params: evaluatorIdParamsSchema, ../contract/src/evaluator-rest.schemas.ts:84
interface Params {
  id: string;
}
type Body = z.infer<typeof updateEvaluatorInputSchema>; // ../contract/src/evaluator-rest.schemas.ts:276
type Response = z.infer<typeof evaluatorWireSchema>; // ../contract/src/evaluator-rest.schemas.ts:78
```

#### `DELETE /:id` · `deleteApiEvaluatorsById`

Archive (soft-delete) an evaluator

Permission `evaluations:delete`. Credential `project`. Declared at `src/transport/evaluator.rest.ts:423`.

Answers at `/api/evaluators/:id`, `/api/v1/evaluators/:id`; also, undocumented, `/api/evaluators/2026-08-07/:id`, `/api/v1/evaluators/2026-08-07/:id`, `/api/evaluators/latest/:id`, `/api/v1/evaluators/latest/:id`.

```typescript
type Params = z.infer<typeof evaluatorIdParamsSchema>; // ../contract/src/evaluator-rest.schemas.ts:84
// Response: archivedEvaluatorResponseSchema, ../contract/src/evaluator-rest.schemas.ts:100
interface Response {
  success: boolean;
}
```

#### `GET /:evaluatorId/versions` · `getApiEvaluatorsVersions`

List an evaluator's versions, newest first, with the labels on each

Permission `evaluations:view`. Declared at `src/transport/evaluator.rest.ts:448`.

Answers at `/api/evaluators/:evaluatorId/versions`, `/api/v1/evaluators/:evaluatorId/versions`; also, undocumented, `/api/evaluators/2026-08-07/:evaluatorId/versions`, `/api/v1/evaluators/2026-08-07/:evaluatorId/versions`, `/api/evaluators/latest/:evaluatorId/versions`, `/api/v1/evaluators/latest/:evaluatorId/versions`.

```typescript
// Params: evaluatorVersionsRestParamsSchema, ../contract/src/evaluator-rest.schemas.ts:310
interface Params {
  evaluatorId: string;
}
type Response = z.infer<typeof evaluatorVersionListResponseSchema>; // ../contract/src/evaluator-rest.schemas.ts:376
```

#### `POST /:evaluatorId/versions/:version/restore` · `postApiEvaluatorsVersionRestore`

Restore an evaluator version

Permission `evaluations:update`. Credential `project`. Declared at `src/transport/evaluator.rest.ts:468`.

Answers at `/api/evaluators/:evaluatorId/versions/:version/restore`, `/api/v1/evaluators/:evaluatorId/versions/:version/restore`; also, undocumented, `/api/evaluators/2026-08-07/:evaluatorId/versions/:version/restore`, `/api/v1/evaluators/2026-08-07/:evaluatorId/versions/:version/restore`, `/api/evaluators/latest/:evaluatorId/versions/:version/restore`, `/api/v1/evaluators/latest/:evaluatorId/versions/:version/restore`.

```typescript
// Params: evaluatorVersionRestParamsSchema, ../contract/src/evaluator-rest.schemas.ts:320
interface Params {
  evaluatorId: string;
  version: number;
}
// Body: evaluatorRestoreRestBodySchema, ../contract/src/evaluator-rest.schemas.ts:333
interface Body {
  commitMessage?: string;
}
type Response = z.infer<typeof evaluatorRestoreResponseSchema>; // ../contract/src/evaluator-rest.schemas.ts:346
```

#### `PUT /:evaluatorId/labels/:label` · `putApiEvaluatorsLabel`

Point a deploy label, such as production, at one of the evaluator's versions

Permission `evaluators:deploy`. Credential `project`. Declared at `src/transport/evaluator.rest.ts:511`.

Answers at `/api/evaluators/:evaluatorId/labels/:label`, `/api/v1/evaluators/:evaluatorId/labels/:label`; also, undocumented, `/api/evaluators/2026-08-07/:evaluatorId/labels/:label`, `/api/v1/evaluators/2026-08-07/:evaluatorId/labels/:label`, `/api/evaluators/latest/:evaluatorId/labels/:label`, `/api/v1/evaluators/latest/:evaluatorId/labels/:label`.

```typescript
// Params: evaluatorLabelRestParamsSchema, ../contract/src/evaluator-rest.schemas.ts:356
interface Params {
  evaluatorId: string;
  label: string;
}
// Body: evaluatorLabelRestBodySchema, ../contract/src/evaluator-rest.schemas.ts:365
interface Body {
  version: number;
}
// Response: evaluatorLabelResponseSchema, ../contract/src/evaluator-rest.schemas.ts:387
interface Response {
  label: string;
  version: number;
  versionId: string;
}
```

#### `DELETE /:evaluatorId/labels/:label` · `deleteApiEvaluatorsLabel`

Remove a deploy label from an evaluator

Permission `evaluators:deploy`. Declared at `src/transport/evaluator.rest.ts:538`.

Answers at `/api/evaluators/:evaluatorId/labels/:label`, `/api/v1/evaluators/:evaluatorId/labels/:label`; also, undocumented, `/api/evaluators/2026-08-07/:evaluatorId/labels/:label`, `/api/v1/evaluators/2026-08-07/:evaluatorId/labels/:label`, `/api/evaluators/latest/:evaluatorId/labels/:label`, `/api/v1/evaluators/latest/:evaluatorId/labels/:label`.

```typescript
type Params = z.infer<typeof evaluatorLabelRestParamsSchema>; // ../contract/src/evaluator-rest.schemas.ts:356
// Response: evaluatorLabelRemovedSchema, ../contract/src/evaluator-rest.schemas.ts:397
interface Response {
  label: string;
  removed: true;
}
```

## tRPC transport

### `evaluators`

Contract `../contract/src/evaluator.trpc.ts:43`, router `src/transport/evaluator.trpc.ts:67`.

| Procedure                                | Kind     | Gate                            | Input                                       | Output                             |
| ---------------------------------------- | -------- | ------------------------------- | ------------------------------------------- | ---------------------------------- |
| `evaluators.getAll`                      | query    | Permission `evaluations:view`   | `evaluatorApiProjectInputSchema`            | inline                             |
| `evaluators.getById`                     | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorIdInputSchema`        | inline                             |
| `evaluators.getBySlug`                   | query    | Permission `evaluations:view`   | `evaluatorApiSlugInputSchema`               | inline                             |
| `evaluators.detectedPiiBeforePrice`      | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorIdInputSchema`        | inline                             |
| `evaluators.listTemplates`               | query    | Permission `evaluations:view`   | `evaluatorApiProjectInputSchema`            | inline                             |
| `evaluators.proposeTemplate`             | mutation | Permission `evaluations:manage` | `evaluatorProposalInputSchema`              | `evaluatorProposalSchema`          |
| `evaluators.getCreationAllowance`        | query    | Permission `evaluations:create` | `evaluatorApiProjectInputSchema`            | `evaluatorCreationAllowanceSchema` |
| `evaluators.create`                      | mutation | Permission `evaluations:create` | `evaluatorApiCreateInputSchema`             | `evaluatorSchema`                  |
| `evaluators.update`                      | mutation | Permission `evaluations:update` | `evaluatorApiUpdateInputSchema`             | `evaluatorSchema`                  |
| `evaluators.checkUpdate`                 | mutation | Permission `evaluations:update` | `evaluatorApiUpdateInputSchema`             | inline                             |
| `evaluators.useWorkflowVersion`          | mutation | Permission `evaluations:update` | `evaluatorApiUseWorkflowVersionInputSchema` | `evaluatorSchema`                  |
| `evaluators.followLatestWorkflowVersion` | mutation | Permission `evaluations:update` | `evaluatorApiEvaluatorIdInputSchema`        | `evaluatorSchema`                  |
| `evaluators.getRelatedEntities`          | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorIdInputSchema`        | `evaluatorRelatedEntitiesSchema`   |
| `evaluators.listByWorkflow`              | query    | Permission `workflows:view`     | `evaluatorApiWorkflowInputSchema`           | inline                             |
| `evaluators.cascadeArchive`              | mutation | Permission `evaluations:manage` | `evaluatorApiEvaluatorIdInputSchema`        | `evaluatorCascadeArchiveSchema`    |
| `evaluators.delete`                      | mutation | Permission `evaluations:delete` | `evaluatorApiEvaluatorIdInputSchema`        | `evaluatorSchema`                  |
| `evaluators.getWorkflowFields`           | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorIdInputSchema`        | `evaluatorWorkflowFieldsSchema`    |
| `evaluators.getCopies`                   | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorInputSchema`          | inline                             |
| `evaluators.copy`                        | mutation | Permission `evaluations:manage` | `evaluatorApiCopyInputSchema`               | `evaluatorSchema`                  |
| `evaluators.pushToCopies`                | mutation | Permission `evaluations:manage` | `evaluatorApiPushToCopiesInputSchema`       | `evaluatorPushToCopiesSchema`      |
| `evaluators.syncFromSource`              | mutation | Permission `evaluations:manage` | `evaluatorApiEvaluatorInputSchema`          | `evaluatorSyncFromSourceSchema`    |
| `evaluators.getHistory`                  | query    | Permission `evaluations:view`   | `evaluatorApiEvaluatorInputSchema`          | inline                             |
| `evaluators.disableAsEvaluator`          | mutation | Permission `workflows:update`   | `evaluatorApiWorkflowInputSchema`           | `evaluatorWorkflowSwitchedSchema`  |
| `evaluators.toggleSaveAsEvaluator`       | mutation | Permission `workflows:update`   | `evaluatorApiWorkflowToggleInputSchema`     | `evaluatorWorkflowSwitchedSchema`  |
| `evaluators.listVersions`                | query    | Permission `evaluations:view`   | `evaluatorVersionsInputSchema`              | `evaluatorVersionsSchema`          |
| `evaluators.assignLabel`                 | mutation | Permission `evaluators:deploy`  | `assignEvaluatorLabelInputSchema`           | `evaluatorLabelSchema`             |
| `evaluators.removeLabel`                 | mutation | Permission `evaluators:deploy`  | `removeEvaluatorLabelInputSchema`           | inline                             |

```typescript
// evaluators.getAll
// Input: evaluatorApiProjectInputSchema, ../contract/src/evaluator.schemas.ts:30
interface Input {
  projectId: string;
}
// Output: evaluatorWithFieldsSchema.array() (inline, ../contract/src/evaluator.trpc.ts:47)

// evaluators.getById
// Input: evaluatorApiEvaluatorIdInputSchema, ../contract/src/evaluator.schemas.ts:57
interface Input {
  id: string;
  projectId: string;
}
// Output: evaluatorWithFieldsSchema.nullable() (inline, ../contract/src/evaluator.trpc.ts:52)

// evaluators.getBySlug
// Input: evaluatorApiSlugInputSchema, ../contract/src/evaluator.schemas.ts:95
interface Input {
  slug: string;
  projectId: string;
}
// Output: evaluatorSchema.nullable() (inline, ../contract/src/evaluator.trpc.ts:56)

// evaluators.detectedPiiBeforePrice
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
// Output: inline, ../contract/src/evaluator.trpc.ts:61
type Output = boolean;

// evaluators.listTemplates
type Input = z.infer<typeof evaluatorApiProjectInputSchema>; // ../contract/src/evaluator.schemas.ts:30
// Output: evaluatorTemplateSchema.array() (inline, ../contract/src/evaluator.trpc.ts:66)

// evaluators.proposeTemplate
// Input: evaluatorProposalInputSchema, ../contract/src/evaluator-proposal.ts:23
interface Input {
  projectId: string;
  description: string;
}
type Output = z.infer<typeof evaluatorProposalSchema>; // ../contract/src/evaluator-proposal.ts:38

// evaluators.getCreationAllowance
type Input = z.infer<typeof evaluatorApiProjectInputSchema>; // ../contract/src/evaluator.schemas.ts:30
// Output: evaluatorCreationAllowanceSchema, ../contract/src/evaluator.schemas.ts:45
type Output =
  | {
      capped: false;
    }
  | {
      capped: true;
      used: number;
      max: number;
    };

// evaluators.create
type Input = z.infer<typeof evaluatorApiCreateInputSchema>; // ../contract/src/evaluator.schemas.ts:156
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.update
type Input = z.infer<typeof evaluatorApiUpdateInputSchema>; // ../contract/src/evaluator.schemas.ts:117
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.checkUpdate
type Input = z.infer<typeof evaluatorApiUpdateInputSchema>; // ../contract/src/evaluator.schemas.ts:117
// Output: inline, ../contract/src/evaluator.trpc.ts:88
type Output = unknown;

// evaluators.useWorkflowVersion
// Input: evaluatorApiUseWorkflowVersionInputSchema, ../contract/src/evaluator.schemas.ts:69
interface Input {
  id: string;
  projectId: string;
  workflowVersionId?: string;
}
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.followLatestWorkflowVersion
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.getRelatedEntities
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
// Output: evaluatorRelatedEntitiesSchema, ../contract/src/evaluator.schemas.ts:248
interface Output {
  workflow: {
    id: string;
    name: string;
  } | null;
}

// evaluators.listByWorkflow
// Input: evaluatorApiWorkflowInputSchema, ../contract/src/evaluator.schemas.ts:300
interface Input {
  workflowId: string;
  projectId: string;
}
// Output: inline, ../contract/src/evaluator.trpc.ts:108
type Output = {
  id: string;
  name: string;
}[];

// evaluators.cascadeArchive
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
type Output = z.infer<typeof evaluatorCascadeArchiveSchema>; // ../contract/src/evaluator.schemas.ts:270

// evaluators.delete
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.getWorkflowFields
type Input = z.infer<typeof evaluatorApiEvaluatorIdInputSchema>; // ../contract/src/evaluator.schemas.ts:57
type Output = z.infer<typeof evaluatorWorkflowFieldsSchema>; // ../contract/src/evaluator.schemas.ts:238

// evaluators.getCopies
// Input: evaluatorApiEvaluatorInputSchema, ../contract/src/evaluator.schemas.ts:84
interface Input {
  projectId: string;
  evaluatorId: string;
}
// Output: inline, ../contract/src/evaluator.trpc.ts:127
type Output = {
  id: string;
  name: string;
  projectId: string;
  fullPath: string;
}[];

// evaluators.copy
// Input: evaluatorApiCopyInputSchema, ../contract/src/evaluator.schemas.ts:170
interface Input {
  evaluatorId: string;
  projectId: string;
  sourceProjectId: string;
}
type Output = z.infer<typeof evaluatorSchema>; // ../contract/src/evaluator.ts:78

// evaluators.pushToCopies
// Input: evaluatorApiPushToCopiesInputSchema, ../contract/src/evaluator.schemas.ts:128
interface Input {
  projectId: string;
  evaluatorId: string;
  copyIds?: string[];
}
// Output: evaluatorPushToCopiesSchema, ../contract/src/evaluator.schemas.ts:281
interface Output {
  pushedTo: number;
  selectedCopies: number;
}

// evaluators.syncFromSource
type Input = z.infer<typeof evaluatorApiEvaluatorInputSchema>; // ../contract/src/evaluator.schemas.ts:84
// Output: evaluatorSyncFromSourceSchema, ../contract/src/evaluator.schemas.ts:289
interface Output {
  ok: true;
}

// evaluators.getHistory
type Input = z.infer<typeof evaluatorApiEvaluatorInputSchema>; // ../contract/src/evaluator.schemas.ts:84
// Output: inline, ../contract/src/evaluator.trpc.ts:144
type Output = {
  id: string;
  action: string;
  createdAt: unknown;
  args: unknown;
  user: {
    id: string;
    name: string | null;
    email: string | null;
  } | null;
}[];

// evaluators.disableAsEvaluator
type Input = z.infer<typeof evaluatorApiWorkflowInputSchema>; // ../contract/src/evaluator.schemas.ts:300
// Output: evaluatorWorkflowSwitchedSchema, ../contract/src/evaluator.schemas.ts:320
interface Output {
  success: boolean;
}

// evaluators.toggleSaveAsEvaluator
// Input: evaluatorApiWorkflowToggleInputSchema, ../contract/src/evaluator.schemas.ts:312
interface Input {
  workflowId: string;
  projectId: string;
  isEvaluator: boolean;
  isComponent: boolean;
}
type Output = z.infer<typeof evaluatorWorkflowSwitchedSchema>; // ../contract/src/evaluator.schemas.ts:320

// evaluators.listVersions
// Input: evaluatorVersionsInputSchema, ../contract/src/evaluator-version.ts:160
interface Input {
  projectId: string;
  evaluatorId: string;
}
type Output = z.infer<typeof evaluatorVersionsSchema>; // ../contract/src/evaluator-version.ts:137

// evaluators.assignLabel
// Input: assignEvaluatorLabelInputSchema, ../contract/src/evaluator-version.ts:172
interface Input {
  projectId: string;
  evaluatorId: string;
  label: string;
  version: number;
}
// Output: evaluatorLabelSchema, ../contract/src/evaluator-version.ts:127
interface Output {
  label: string;
  versionId: string;
  version: number;
  updatedAt: unknown;
  updatedById: string | null;
}

// evaluators.removeLabel
// Input: removeEvaluatorLabelInputSchema, ../contract/src/evaluator-version.ts:199
interface Input {
  projectId: string;
  evaluatorId: string;
  label: string;
}
// Output: inline, ../contract/src/evaluator.trpc.ts:167
type Output = unknown;
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `evaluator_lifecycle` (aggregate `evaluator`)

Declared at `src/eventing/evaluator-lifecycle.pipeline.ts:26`. Events: `evaluatorDeletedEventSchema`, `evaluatorCreatedEventSchema`.

| Kind    | Name                     | Handles | Declared at                                       |
| ------- | ------------------------ | ------- | ------------------------------------------------- |
| command | `recordEvaluatorDeleted` | –       | `src/eventing/evaluator-lifecycle.pipeline.ts:31` |
| command | `recordEvaluatorCreated` | –       | `src/eventing/evaluator-lifecycle.pipeline.ts:32` |

### Pipeline `evaluator_workflow_archive_cascade` (aggregate `global`)

Declared at `src/eventing/evaluator-workflow-archive-cascade.pipeline.ts:35`.

| Kind            | Name                        | Handles                                                          | Declared at                                                      |
| --------------- | --------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| peer subscriber | `evaluatorWorkflowArchived` | `lw.workflow.archived` from [workflow](../../workflow/README.md) | `src/eventing/evaluator-workflow-archive-cascade.pipeline.ts:42` |

## Configuration

| Kind   | Leaf            | Environment variable | Declared at                             |
| ------ | --------------- | -------------------- | --------------------------------------- |
| secret | `openAi`        | `OPENAI_API_KEY`     | `src/app/evaluator.app.ts:210`          |
| config | `publicBaseUrl` | `BASE_HOST`          | `../contract/src/evaluator.config.ts:7` |
| config | `isSaas`        | `IS_SAAS`            | `../contract/src/evaluator.config.ts:7` |

<!-- readme:generated:end -->
