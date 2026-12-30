# @langwatch/scenario-process

The server half of [scenario](../README.md). Scenarios and simulations: authored scenarios, their runs and events, exports, and the voice sessions a simulation uses.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("scenario").withRepositories(scenarioRepositories).withChannels(scenarioChannels).withApi(ScenarioModule).withTransports(…, …, …, judgePreviewRest, scenarioAgentTestRest, scenarioEventsRest, scenarioGenerateRest, scenarioRunExportRest, scenarioVoiceRest, scenarioTrpcTransport).provideMiddlewareContext(…).withEventing(scenarioLifecycleEventing).withEventing(simulationProcessingEventing).withEventing(scenarioTraceErasureEventing).withMigrations(…).withTasks(…).withIdIndexes(SCENARIO_ID_INDEXES, …).withIdIndexes(SCENARIO_SECOND_ID_INDEXES, …)`, `src/scenario.module.ts:41`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`ScenarioApi`)

The scenario application: what every scenario door calls, and what peer features such as Suite reach it by.

Peers call these through the token, declared at `../contract/src/scenario.api.ts:290`; nothing else in this package is public.

#### `generateScenario`

```typescript
generateScenario(input: ScenarioGenerateRequest): Promise<ScenarioGenerateResponse>;
```

#### `completeJudgePreviewChat`

One call of the scenario judge on LangWatch Judge (preview): its verdict or its turn decision, answered as the tool call the judge asked for. Throws when the judge may not or cannot answer.

```typescript
completeJudgePreviewChat(input: JudgePreviewChatInput): Promise<JudgePreviewChatCompletion>;
```

#### `reportScenarioEvent`

```typescript
reportScenarioEvent(input: ScenarioEventReportInput): Promise<ScenarioEventReportResult>;
```

#### `offerScenarioBrowserTab`

```typescript
offerScenarioBrowserTab(input: ScenarioEventBrowserTabOfferInput): Promise<ScenarioEventBrowserTabOfferResult>;
```

#### `archiveScenarioEvents`

```typescript
archiveScenarioEvents(input: ScenarioEventArchiveInput): Promise<ScenarioEventArchiveResult>;
```

#### `downloadScenarioRunExport`

```typescript
downloadScenarioRunExport(input: ScenarioRunExportDownloadInput): Promise<ScenarioRunExportDownload>;
```

#### `mintVoiceSession`

```typescript
mintVoiceSession(input: VoiceSessionMintRequest): Promise<VoiceSessionMintResult>;
```

#### `finishVoiceSession`

```typescript
finishVoiceSession(input: VoiceSessionFinishRequest): Promise<VoiceSessionFinishResult>;
```

#### `streamVoiceSessionAudio`

```typescript
streamVoiceSessionAudio(input: VoiceSessionAudioRequest): Promise<VoiceRecordingStream>;
```

#### `streamVoiceRunAudio`

```typescript
streamVoiceRunAudio(input: VoiceRunAudioRequest): Promise<VoiceRunRecordingStream>;
```

#### `testAgentTurn`

```typescript
testAgentTurn(input: TestAgentTurnInput): Promise<AgentTestTurnResult>;
```

#### `testAgentRun`

```typescript
testAgentRun(input: TestAgentRunInput): Promise<AgentTestRunResult>;
```

#### `testHttpAgent`

```typescript
testHttpAgent(input: HttpAgentTestInput & { actorId: string }): Promise<HttpProxyResult>;
```

#### `list`

```typescript
list(input: { projectId: string }): Promise<Scenario[]>;
```

#### `listTestSuites`

```typescript
listTestSuites(input: { projectId: string; includeArchived?: boolean; }): Promise<ScenarioTestSuite[]>;
```

#### `getReferenceStates`

```typescript
getReferenceStates(input: { ids: string[]; projectId: string; }): Promise<ScenarioReferenceState[]>;
```

#### `getRunConfigs`

```typescript
getRunConfigs(input: { ids: string[]; projectId: string }): Promise<ScenarioRunConfig[]>;
```

#### `getModelChoices`

```typescript
getModelChoices(input: { ids: string[]; projectId: string; }): Promise<{ id: string; simulatorModel: string | null; judgeModel: string | null }[]>;
```

#### `resolveRunParameters`

```typescript
resolveRunParameters(input: ResolveScenarioRunParametersInput): Promise<ResolvedScenarioRunParameters>;
```

#### `resolveRunParametersForScenarios`

```typescript
resolveRunParametersForScenarios(input: { scenarios: ScenarioRunConfig[]; values?: RunParameterValues; } & RunTargetDeclarations): Promise<ResolvedScenarioRunParametersForScenario[]>;
```

#### `getNamesByIds`

```typescript
getNamesByIds(input: { ids: string[]; projectId: string; }): Promise<{ id: string; name: string }[]>;
```

#### `findTestSuite`

```typescript
findTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite | null>;
```

#### `createTestSuite`

With a `templateId`, refused with `LimitExceededError` once the Free suite cap is reached.

```typescript
createTestSuite(input: ScenarioTestSuiteCreateInput): Promise<ScenarioTestSuite>;
```

#### `updateTestSuite`

```typescript
updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite>;
```

#### `getTestSuiteRunDefinition`

```typescript
getTestSuiteRunDefinition(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuiteRunDefinition>;
```

#### `archiveTestSuite`

```typescript
archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite>;
```

#### `renameTestSuite`

```typescript
renameTestSuite(input: ScenarioTestSuiteRenameInput): Promise<ScenarioTestSuite>;
```

#### `getInternalSuiteSummaries`

```typescript
getInternalSuiteSummaries(input: SimulationProjectDateRangeInput): Promise<SimulationExternalSetSummary[]>;
```

#### `count`

How many scenarios the project holds.

```typescript
count(input: { projectId: string }): Promise<number>;
```

#### `getById`

One live scenario. Throws `ScenarioNotFoundError` when the project holds none.

```typescript
getById(input: ScenarioIdInput): Promise<Scenario>;
```

#### `readByIdIncludingArchived`

The same read, archived rows included; a miss is `found: false`, not a refusal.

```typescript
readByIdIncludingArchived(input: ScenarioIdInput): Promise<ScenarioLookup>;
```

#### `checkModelsForSave`

Checks the models a save through a public door names for the first time.

```typescript
checkModelsForSave(input: ScenarioModelCheck): Promise<ModelSaveWarning[]>;
```

#### `create`

`sourceTemplateId` marks a scenario a suite template apply creates: the Free scenario cap skips the check and never counts it. Every other create, a copy included, counts.

```typescript
create(input: Omit<ScenarioCreateInput, "lastUpdatedById">, by: ScenarioCaller, options?: { sourceTemplateId?: string }): Promise<Scenario>;
```

#### `update`

```typescript
update(input: Omit<ScenarioUpdateInput, "lastUpdatedById">, by: ScenarioCaller): Promise<Scenario>;
```

#### `archive`

```typescript
archive(input: ScenarioIdInput): Promise<Scenario>;
```

#### `batchArchive`

```typescript
batchArchive(input: { projectId: string; ids: string[]; }): Promise<{ archived: string[]; failed: { id: string; error: string }[] }>;
```

#### `moveToTestSuite`

```typescript
moveToTestSuite(input: ScenarioMoveInput): Promise<Scenario>;
```

#### `duplicate`

```typescript
duplicate(input: Omit<ScenarioDuplicateInput, "lastUpdatedById">, by: ScenarioCaller): Promise<Scenario>;
```

#### `listVersions`

```typescript
listVersions(input: ScenarioVersionListInput): Promise<{ versions: ScenarioVersionSummary[]; nextCursor: number | null }>;
```

#### `getVersion`

```typescript
getVersion(input: ScenarioVersionInput): Promise<ScenarioVersionDetail>;
```

#### `restoreVersion`

```typescript
restoreVersion(input: Omit<ScenarioVersionRestoreInput, "actor">, by: ScenarioCaller): Promise<Scenario>;
```

#### `getUserProfiles`

The people a version history names, for the author column.

```typescript
getUserProfiles(input: UserProfilesInput): Promise<UserFullProfile[]>;
```

#### `launchRun`

Resolves, validates and queues one run: the tRPC `run` and the scenario canary share it.

```typescript
launchRun(input: ScenarioLaunchRunInput): Promise<ScenarioRunScheduled>;
```

#### `prefetchExecution`

```typescript
prefetchExecution(input: ScenarioExecutionPrefetchInput): Promise<ScenarioExecutionPrefetchResult>;
```

#### `assertSimulationRunAllowed`

Asks the plan's run cap once, so a caller about to queue a batch is refused before any run.

```typescript
assertSimulationRunAllowed(input: { projectId: string }): Promise<void>;
```

#### `queueSimulationRun`

```typescript
queueSimulationRun(input: QueueSimulationRunInput): Promise<void>;
```

#### `computeRunMetrics`

Queues a settled simulation trace's run metrics onto simulation_processing.

```typescript
computeRunMetrics(input: ComputeRunMetricsCommandData): Promise<void>;
```

#### `cancelJob`

```typescript
cancelJob(input: CancelScenarioRunInput): Promise<{ cancelled: boolean }>;
```

#### `cancelBatchRun`

```typescript
cancelBatchRun(input: CancelScenarioBatchInput): Promise<{ cancelledCount: number; skippedCount: number }>;
```

#### `readSuiteRunData`

```typescript
readSuiteRunData(input: { projectId: string; scenarioSetId?: string; limit: number; cursor?: string; startDate?: number; endDate?: number; sinceTimestamp?: number; }): Promise<SimulationAllSuitesRunData>;
```

#### `getScenarioSetsData`

```typescript
getScenarioSetsData(input: SimulationProjectDateRangeInput): Promise<SimulationSetData[]>;
```

#### `getLastResultSummaries`

```typescript
getLastResultSummaries(input: SimulationLastResultSummariesInput): Promise<SimulationLastResultSummary[]>;
```

#### `getLastUpdatedAt`

```typescript
getLastUpdatedAt(input: SimulationLastUpdatedInput): Promise<number>;
```

#### `getRunDataForScenarioSet`

```typescript
getRunDataForScenarioSet(input: SimulationScenarioSetRunsInput): Promise<{ runs: SimulationRunData[]; nextCursor?: string; hasMore: boolean }>;
```

#### `findScenarioRunData`

```typescript
findScenarioRunData(input: SimulationScenarioRunInput): Promise<SimulationRunData | null>;
```

#### `getRunState`

One run by its id. Throws `not_found` when the project holds none.

```typescript
getRunState(input: SimulationScenarioRunInput): Promise<SimulationRunData>;
```

#### `listSimulationRuns`

The public API's run listing, by batch, by set, or across every suite.

```typescript
listSimulationRuns(input: SimulationRunListInput): Promise<SimulationRunListResponse>;
```

#### `getSimulationRun`

One run for the public API. Throws `SimulationRunNotFoundError` when absent.

```typescript
getSimulationRun(input: SimulationRunLookupInput): Promise<SimulationRunRestResponse>;
```

#### `getBatchSummary`

One batch's summary for the public API. Throws `BatchRunNotFoundError` when absent.

```typescript
getBatchSummary(input: { projectId: string; batchRunId: string; }): Promise<SimulationBatchSummaryRest>;
```

#### `getBatchRunCountForScenarioSet`

```typescript
getBatchRunCountForScenarioSet(input: SimulationExternalSetCountInput): Promise<number>;
```

#### `getBatchHistoryForScenarioSet`

```typescript
getBatchHistoryForScenarioSet(input: SimulationBatchHistoryInput): Promise<SimulationBatchHistory>;
```

#### `getRunDataForBatchRun`

```typescript
getRunDataForBatchRun(input: SimulationBatchRunInput): Promise<SimulationBatchRunData>;
```

#### `getExternalSetSummaries`

```typescript
getExternalSetSummaries(input: SimulationProjectDateRangeInput): Promise<SimulationExternalSetSummary[]>;
```

#### `getRunDataForAllSuites`

```typescript
getRunDataForAllSuites(input: SimulationAllSuitesInput): Promise<SimulationAllSuitesRunData>;
```

#### `simulationUpdates`

Frames published for this project's live simulation stream.

```typescript
simulationUpdates(input: { projectId: string; signal?: AbortSignal; }): AsyncIterable<SimulationStreamFrame>;
```

#### `startTabPresence`

Registers one open browser tab, and hands back how to retire it.

```typescript
startTabPresence(registration: ScenarioTabRegistration): Promise<ScenarioTabPresence>;
```

#### `acceptVoiceMediaUpgrade`

Hands one Twilio media upgrade to the scenario child that registered its nonce.

```typescript
acceptVoiceMediaUpgrade(upgrade: VoiceMediaUpgrade): void;
```

#### `watchSimulationUpdates`

One tab's live stream: its parked navigate first, then the project's frames.

```typescript
watchSimulationUpdates(input: SimulationUpdateWatchInput): AsyncIterable<SimulationStreamFrame>;
```

#### `getResultsOverview`

```typescript
getResultsOverview(input: { filter: ResultsFilter; groupBy: ResultsGroupBy; }): Promise<ResultsOverview>;
```

#### `getResultAtoms`

```typescript
getResultAtoms(input: { filter: ResultsFilter; limit: number; cursor?: string; }): Promise<{ atoms: ResultAtom[]; nextCursor?: string; hasMore: boolean }>;
```

#### `getCodeScenarios`

```typescript
getCodeScenarios(input: { projectId: string; startDate: number; endDate?: number; }): Promise<CodeScenario[]>;
```

#### `getRunTargets`

```typescript
getRunTargets(input: { projectId: string; startDate: number; endDate?: number; }): Promise<RunTarget[]>;
```

#### `getRunConfigurations`

```typescript
getRunConfigurations(input: { projectId: string; startDate?: number; endDate?: number; limit?: number; }): Promise<RunConfigurationEntryResponse[]>;
```

#### `platformUrl`

The platform's own address for one scenario or run, in the interface the project reads.

```typescript
platformUrl(input: { projectId: string; projectSlug: string; resource: { scenarioId: string } | { scenarioRunId: string }; }): Promise<string>;
```

#### `findBatchSummary`

The pass/fail counts of one batch run, or null when the project holds none.

```typescript
findBatchSummary(input: { projectId: string; batchRunId: string; }): Promise<SimulationBatchSummary | null>;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<ScenarioUsageCount>;
```

#### `findRunCountsByProject`

Runs started in `[since, until)` per project of one organization; counts only.

```typescript
findRunCountsByProject(input: SimulationRunCountsInput): Promise<SimulationProjectRunCount[]>;
```

#### `listStoredErrorLeftovers`

Projects whose stored error texts still hold a key, with counts and why each row is kept.

```typescript
listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage>;
```

## REST transport

### `judgePreviewRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/judge-preview.rest.ts:16` |
| Base URL    | none: each route's path is its address   |
| Addressing  | literal                                  |
| Credential  | project                                  |

#### `POST /api/judge-preview/v1/chat/completions` · `completeJudgePreviewChat`

Answer one call of the scenario judge with LangWatch Judge (preview): the verdict on a run's criteria, or whether the conversation goes on. Not streamed. LangWatch Cloud only.

Permission `scenarios:create`. Hidden from the OpenAPI document. Declared at `src/transport/judge-preview.rest.ts:20`.

Answers at `/api/judge-preview/v1/chat/completions`.

```typescript
type Body = z.infer<typeof judgePreviewChatRequestSchema>; // ../contract/src/judge-preview-chat.ts:44
type Response = z.infer<typeof judgePreviewChatCompletionSchema>; // ../contract/src/judge-preview-chat.ts:85
```

### `scenarioAgentTestRest`

|             |                                                |
| ----------- | ---------------------------------------------- |
| Declared at | `src/transport/scenario-agent-test.rest.ts:25` |
| Base URL    | none: each route's path is its address         |
| Addressing  | literal                                        |
| Credential  | project                                        |

#### `POST /api/v1/agents/:id/test` · `testAgent`

Schedule a scripted test run and return its run identifiers

Permission `scenarios:create`. Declared at `src/transport/scenario-agent-test.rest.ts:30`.

Answers at `/api/v1/agents/:id/test`.

```typescript
// Params: agentTestRestParamsSchema, ../contract/src/scenario-rest.schemas.ts:326
interface Params {
  id: string;
}
// Body: testAgentBodySchema, ../contract/src/scenario-rest.schemas.ts:331
type Body = Record<string, unknown>;
// Response: agentTestRunResponseSchema, ../contract/src/scenario-rest.schemas.ts:342
interface Response {
  scenarioRunId: string;
  batchRunId: string;
  setId: string;
}
```

### `scenarioEventsRest`

|             |                                                        |
| ----------- | ------------------------------------------------------ |
| Declared at | `src/transport/scenario-event.rest.ts:29`              |
| Base URL    | `/api/scenario-events`, twin `/api/v1/scenario-events` |
| Addressing  | dated                                                  |
| Credential  | project                                                |
| Versions    | `2026-08-07`                                           |

#### `POST /` · `reportScenarioEvent`

Create a new scenario event

Permission `scenarios:create`. Declared at `src/transport/scenario-event.rest.ts:32`.

Answers at `/api/scenario-events`, `/api/v1/scenario-events`; also, undocumented, `/api/scenario-events/2026-08-07`, `/api/v1/scenario-events/2026-08-07`, `/api/scenario-events/latest`, `/api/v1/scenario-events/latest`.

```typescript
type Body = z.infer<typeof scenarioEventSchema>; // ../contract/src/schemas/event-schemas.ts:530
// Response: inline, src/transport/scenario-event.rest.ts:37
interface Response {
  success: boolean;
  url?: string | null;
}
```

#### `POST /browser-tab` · `offerScenarioBrowserTab`

Offer a batch run to an already-open simulations tab on the caller's machine. Returns whether a live tab took it.

Permission `scenarios:create`. Declared at `src/transport/scenario-event.rest.ts:60`.

Answers at `/api/scenario-events/browser-tab`, `/api/v1/scenario-events/browser-tab`; also, undocumented, `/api/scenario-events/2026-08-07/browser-tab`, `/api/v1/scenario-events/2026-08-07/browser-tab`, `/api/scenario-events/latest/browser-tab`, `/api/v1/scenario-events/latest/browser-tab`.

```typescript
// Body: scenarioEventBrowserTabBodySchema, ../contract/src/scenario-event.schemas.ts:14
interface Body {
  tabKey: string;
  batchRunId: string;
  scenarioSetId?: string;
}
// Response: inline, src/transport/scenario-event.rest.ts:65
interface Response {
  delivered: boolean;
  url: string;
}
```

#### `DELETE /` · `archiveScenarioEvents`

Archive simulation runs. Pass exactly one of scenarioSetId (archives every run in the set; scenarioSetId=default targets the implicit default set) or scenarioRunId (archives that one run).

Permission `scenarios:manage`. Declared at `src/transport/scenario-event.rest.ts:80`.

Answers at `/api/scenario-events`, `/api/v1/scenario-events`; also, undocumented, `/api/scenario-events/2026-08-07`, `/api/v1/scenario-events/2026-08-07`, `/api/scenario-events/latest`, `/api/v1/scenario-events/latest`.

```typescript
// Query: scenarioEventArchiveQuerySchema, ../contract/src/scenario-event.schemas.ts:46
interface Query {
  scenarioSetId?: string;
  scenarioRunId?: string;
}
// Response: scenarioEventArchiveOutputSchema, ../contract/src/scenario-event.schemas.ts:32
interface Response {
  archived: number;
  failed: number;
  scenarioSetId?: string;
  hasMore?: boolean;
  scenarioRunId?: string;
}
```

### `scenarioGenerateRest`

|             |                                              |
| ----------- | -------------------------------------------- |
| Declared at | `src/transport/scenario-generate.rest.ts:10` |
| Base URL    | none: each route's path is its address       |
| Addressing  | literal                                      |
| Credential  | browser                                      |

#### `POST /api/scenario/generate` · `generateScenario`

Generate or refine a scenario with the author-assist model

Permission `scenarios:manage`. Declared at `src/transport/scenario-generate.rest.ts:15`.

Answers at `/api/scenario/generate`.

```typescript
// Body: scenarioGenerateRequestSchema, ../contract/src/scenario-generate.schemas.ts:38
interface Body {
  prompt: string;
  currentScenario: {
    name: string;
    situation: string;
    criteria: string[];
  } | null;
  projectId: string;
}
// Response: scenarioGenerateResponseSchema, ../contract/src/scenario-generate.schemas.ts:48
interface Response {
  scenario: {
    name: string;
    situation: string;
    criteria: string[];
  };
}
```

### `scenarioRunExportRest`

|             |                                               |
| ----------- | --------------------------------------------- |
| Declared at | `src/transport/scenario-run-export.rest.ts:8` |
| Base URL    | none: each route's path is its address        |
| Addressing  | literal                                       |
| Credential  | browser                                       |

#### `POST /api/export/scenario-runs/download` · `downloadScenarioRunExport`

Stream a project's simulation run history as gzipped CSV

Permission `scenarios:view`. Declared at `src/transport/scenario-run-export.rest.ts:13`.

Answers at `/api/export/scenario-runs/download`.

```typescript
// Body: scenarioRunExportRequestSchema, ../contract/src/features/run/scenario-run-export.ts:32
interface Body {
  projectId: string;
  mode: "full" | "criteria";
  scenarioSetId?: string;
  scenarioId?: string;
  passFailStatus?: "pass" | "fail" | "stalled";
  startDate?: number;
  endDate?: number;
}
// Response: inline, src/transport/scenario-run-export.rest.ts:19
type Response = unknown;
```

### `scenarioVoiceRest`

|             |                                           |
| ----------- | ----------------------------------------- |
| Declared at | `src/transport/scenario-voice.rest.ts:20` |
| Base URL    | none: each route's path is its address    |
| Addressing  | literal                                   |
| Credential  | browser                                   |

#### `POST /api/voice/session` · `mintVoiceSession`

Mint a signed-URL session for a browser voice call

Authenticated: The voice flag and scenarios:create are checked in the app; evaluations:manage only when the call creates an agent, which a finish learns from its verified session token (#8021). Declared at `src/transport/scenario-voice.rest.ts:25`.

Answers at `/api/voice/session`.

```typescript
// Body: voiceSessionMintInputSchema, ../contract/src/voice/voice-session.schemas.ts:20
interface Body {
  projectId: string;
  transport: "elevenlabs_convai" | "phone";
  agentId: string;
  agentRowId?: string;
  scenarioId?: string;
}
// Response: voiceSessionMintResultSchema, ../contract/src/voice/voice-session.schemas.ts:73
interface Response {
  transport: "elevenlabs_convai" | "phone";
  sessionToken: string;
  maxDurationSeconds: number;
  connect: {
    signedUrl: string;
  };
}
```

#### `POST /api/voice/session/:sessionId/finish` · `finishVoiceSession`

Ingest a finished browser voice call as a scenario run

Authenticated: The voice flag and scenarios:create are checked in the app; evaluations:manage only when the call creates an agent, which a finish learns from its verified session token (#8021). Declared at `src/transport/scenario-voice.rest.ts:35`.

Answers at `/api/voice/session/:sessionId/finish`.

```typescript
// Params: voiceSessionFinishParamsSchema, ../contract/src/voice/voice-session.schemas.ts:60
interface Params {
  sessionId: string;
}
type Body = z.infer<typeof voiceSessionFinishInputSchema>; // ../contract/src/voice/voice-session.schemas.ts:52
// Response: voiceSessionFinishResultSchema, ../contract/src/voice/voice-session.schemas.ts:90
interface Response {
  runId: string;
  agentId: string;
  source: "provider" | "browser";
  hasFetchFailed: boolean;
  hasAudio: boolean;
  audioUrl?: string;
  scenarioSetId?: string;
}
```

#### `GET /api/voice/session/:conversationId/audio` · `streamVoiceSessionAudio`

Stream a voice call's recording from its provider

Permission `scenarios:view`. Declared at `src/transport/scenario-voice.rest.ts:46`.

Answers at `/api/voice/session/:conversationId/audio`.

```typescript
// Params: voiceSessionAudioParamsSchema, ../contract/src/voice/voice-session.schemas.ts:109
interface Params {
  conversationId: string;
}
// Query: voiceSessionAudioQuerySchema, ../contract/src/voice/voice-session.schemas.ts:115
interface Query {
  projectId: string;
}
// Response: inline, src/transport/scenario-voice.rest.ts:50
type Response = unknown;
```

#### `GET /api/voice/run/:scenarioRunId/audio` · `streamVoiceRunAudio`

Stream a headless voice run's whole-call recording from its provider

Permission `scenarios:view`. Declared at `src/transport/scenario-voice.rest.ts:65`.

Answers at `/api/voice/run/:scenarioRunId/audio`.

```typescript
// Params: voiceRunAudioParamsSchema, ../contract/src/voice/voice-session.schemas.ts:130
interface Params {
  scenarioRunId: string;
}
type Query = z.infer<typeof voiceSessionAudioQuerySchema>; // ../contract/src/voice/voice-session.schemas.ts:115
// Response: inline, src/transport/scenario-voice.rest.ts:69
type Response = unknown;
```

### `createScenarioRest`

|             |                                            |
| ----------- | ------------------------------------------ |
| Declared at | `src/transport/scenario.rest.ts:155`       |
| Base URL    | `/api/scenarios`, twin `/api/v1/scenarios` |
| Addressing  | dated                                      |
| Credential  | project                                    |
| Versions    | `2026-08-07`                               |

#### `GET /` · `getApiScenarios`

Get all scenarios for a project

Permission `scenarios:view`. Declared at `src/transport/scenario.rest.ts:160`.

Answers at `/api/scenarios`, `/api/v1/scenarios`; also, undocumented, `/api/scenarios/2026-08-07`, `/api/v1/scenarios/2026-08-07`, `/api/scenarios/latest`, `/api/v1/scenarios/latest`.

```typescript
// Response: z.array(scenarioRestResponseWithPlatformUrlSchema) (inline, src/transport/scenario.rest.ts:162)
```

#### `GET /:id` · `getApiScenariosById`

Get a specific scenario by ID

Permission `scenarios:view`. Declared at `src/transport/scenario.rest.ts:181`.

Answers at `/api/scenarios/:id`, `/api/v1/scenarios/:id`; also, undocumented, `/api/scenarios/2026-08-07/:id`, `/api/v1/scenarios/2026-08-07/:id`, `/api/scenarios/latest/:id`, `/api/v1/scenarios/latest/:id`.

```typescript
// Params: scenarioRestIdParamsSchema, ../contract/src/scenario-rest.schemas.ts:301
interface Params {
  id: string;
}
type Response = z.infer<typeof scenarioRestResponseWithPlatformUrlSchema>; // ../contract/src/scenario-rest.schemas.ts:114
```

#### `POST /` · `postApiScenarios`

Create a new scenario

Permission `scenarios:create`. Declared at `src/transport/scenario.rest.ts:205`.

Answers at `/api/scenarios`, `/api/v1/scenarios`; also, undocumented, `/api/scenarios/2026-08-07`, `/api/v1/scenarios/2026-08-07`, `/api/scenarios/latest`, `/api/v1/scenarios/latest`.

```typescript
type Body = z.infer<typeof scenarioRestCreateSchema>; // ../contract/src/scenario-rest.schemas.ts:262
type Response = z.infer<typeof savedScenarioRestResponseSchema>; // ../contract/src/scenario-rest.schemas.ts:125
```

#### `PUT /:id` · `putApiScenariosById`

Update an existing scenario

Permission `scenarios:update`. Declared at `src/transport/scenario.rest.ts:264`.

Answers at `/api/scenarios/:id`, `/api/v1/scenarios/:id`; also, undocumented, `/api/scenarios/2026-08-07/:id`, `/api/v1/scenarios/2026-08-07/:id`, `/api/scenarios/latest/:id`, `/api/v1/scenarios/latest/:id`.

```typescript
type Params = z.infer<typeof scenarioRestIdParamsSchema>; // ../contract/src/scenario-rest.schemas.ts:301
type Body = z.infer<typeof scenarioRestUpdateSchema>; // ../contract/src/scenario-rest.schemas.ts:294
type Response = z.infer<typeof savedScenarioRestResponseSchema>; // ../contract/src/scenario-rest.schemas.ts:125
```

#### `PATCH /:id` · `patchApiScenariosById`

Update an existing scenario

Permission `scenarios:update`. Declared at `src/transport/scenario.rest.ts:299`.

Answers at `/api/scenarios/:id`, `/api/v1/scenarios/:id`; also, undocumented, `/api/scenarios/2026-08-07/:id`, `/api/v1/scenarios/2026-08-07/:id`, `/api/scenarios/latest/:id`, `/api/v1/scenarios/latest/:id`.

```typescript
type Params = z.infer<typeof scenarioRestIdParamsSchema>; // ../contract/src/scenario-rest.schemas.ts:301
type Body = z.infer<typeof scenarioRestUpdateSchema>; // ../contract/src/scenario-rest.schemas.ts:294
type Response = z.infer<typeof savedScenarioRestResponseSchema>; // ../contract/src/scenario-rest.schemas.ts:125
```

#### `DELETE /:id` · `deleteApiScenariosById`

Archive (soft-delete) a scenario

Permission `scenarios:manage`. Declared at `src/transport/scenario.rest.ts:337`.

Answers at `/api/scenarios/:id`, `/api/v1/scenarios/:id`; also, undocumented, `/api/scenarios/2026-08-07/:id`, `/api/v1/scenarios/2026-08-07/:id`, `/api/scenarios/latest/:id`, `/api/v1/scenarios/latest/:id`.

```typescript
type Params = z.infer<typeof scenarioRestIdParamsSchema>; // ../contract/src/scenario-rest.schemas.ts:301
// Response: scenarioRestArchivedSchema, ../contract/src/scenario-rest.schemas.ts:316
interface Response {
  id: string;
  archived: boolean;
}
```

#### `GET /:id/versions` · `getApiScenariosByIdVersions`

List the saved versions of a scenario, newest first. A scenario saved before versions were recorded closes its history with a synthesized Created entry.

Permission `scenarios:view`. Declared at `src/transport/scenario.rest.ts:363`.

Answers at `/api/scenarios/:id/versions`, `/api/v1/scenarios/:id/versions`; also, undocumented, `/api/scenarios/2026-08-07/:id/versions`, `/api/v1/scenarios/2026-08-07/:id/versions`, `/api/scenarios/latest/:id/versions`, `/api/v1/scenarios/latest/:id/versions`.

```typescript
type Params = z.infer<typeof scenarioRestIdParamsSchema>; // ../contract/src/scenario-rest.schemas.ts:301
// Query: scenarioRestListVersionsQuerySchema, ../contract/src/scenario-rest.schemas.ts:209
interface Query {
  limit?: number;
  cursor?: number;
}
// Response: scenarioRestVersionListResponseSchema, ../contract/src/scenario-rest.schemas.ts:166
interface Response {
  versions: {
    version: number;
    authorLabel: string | null;
    authorId: string | null;
    changeDescription: string | null;
    changedFields: string[];
    createdAt: string;
    isSynthesized: boolean;
  }[];
  nextCursor: number | null;
}
```

#### `GET /:id/versions/:version` · `getApiScenariosByIdVersionsByVersion`

Get one saved version of a scenario, with the name, situation, criteria, labels and parameters as that version saved them.

Permission `scenarios:view`. Declared at `src/transport/scenario.rest.ts:401`.

Answers at `/api/scenarios/:id/versions/:version`, `/api/v1/scenarios/:id/versions/:version`; also, undocumented, `/api/scenarios/2026-08-07/:id/versions/:version`, `/api/v1/scenarios/2026-08-07/:id/versions/:version`, `/api/scenarios/latest/:id/versions/:version`, `/api/v1/scenarios/latest/:id/versions/:version`.

```typescript
// Params: scenarioRestIdVersionParamsSchema, ../contract/src/scenario-rest.schemas.ts:310
interface Params {
  id: string;
  version: number;
}
type Response = z.infer<typeof scenarioRestVersionDetailResponseSchema>; // ../contract/src/scenario-rest.schemas.ts:194
```

### `createSimulationRunsRest`

|             |                                                        |
| ----------- | ------------------------------------------------------ |
| Declared at | `src/transport/simulation-run.rest.ts:50`              |
| Base URL    | `/api/simulation-runs`, twin `/api/v1/simulation-runs` |
| Addressing  | dated                                                  |
| Credential  | project                                                |
| Versions    | `2026-08-07`                                           |

#### `GET /` · `getApiSimulationRuns`

List simulation runs, optionally filtered by scenarioSetId or batchRunId. Set-level and unfiltered listings trim each run to its first few messages and report the trim as `messagesTruncated`; pass `include=messages` to read whole conversations, which caps the page at 20 runs, ending on a batch boundary. A batch-scoped listing always carries whole conversations.

Permission `scenarios:view`. Declared at `src/transport/simulation-run.rest.ts:54`.

Answers at `/api/simulation-runs`, `/api/v1/simulation-runs`; also, undocumented, `/api/simulation-runs/2026-08-07`, `/api/v1/simulation-runs/2026-08-07`, `/api/simulation-runs/latest`, `/api/v1/simulation-runs/latest`.

```typescript
// Query: simulationRunListQuerySchema, ../contract/src/features/simulation/simulation-run.schemas.ts:150
interface Query {
  scenarioSetId?: string;
  batchRunId?: string;
  limit?: number;
  cursor?: string;
  include?: "messages";
}
type Response = z.infer<typeof simulationRunListResponseSchema>; // ../contract/src/features/simulation/simulation-run.schemas.ts:182
```

#### `GET /:scenarioRunId` · `getApiSimulationRunsByScenarioRunId`

Get a single simulation run by its ID

Permission `scenarios:view`. Declared at `src/transport/simulation-run.rest.ts:73`.

Answers at `/api/simulation-runs/:scenarioRunId`, `/api/v1/simulation-runs/:scenarioRunId`; also, undocumented, `/api/simulation-runs/2026-08-07/:scenarioRunId`, `/api/v1/simulation-runs/2026-08-07/:scenarioRunId`, `/api/simulation-runs/latest/:scenarioRunId`, `/api/v1/simulation-runs/latest/:scenarioRunId`.

```typescript
// Params: scenarioRunIdParamsSchema, ../contract/src/features/simulation/simulation-run.schemas.ts:168
interface Params {
  scenarioRunId: string;
}
type Response = z.infer<typeof scenarioRunRestResponseWithPlatformUrlSchema>; // ../contract/src/features/simulation/simulation-run.schemas.ts:99
```

#### `GET /batches/list` · `getApiSimulationRunsBatchesList`

List batch summaries for a scenario set (pass/fail counts per batch)

Permission `scenarios:view`. Declared at `src/transport/simulation-run.rest.ts:92`.

Answers at `/api/simulation-runs/batches/list`, `/api/v1/simulation-runs/batches/list`; also, undocumented, `/api/simulation-runs/2026-08-07/batches/list`, `/api/v1/simulation-runs/2026-08-07/batches/list`, `/api/simulation-runs/latest/batches/list`, `/api/v1/simulation-runs/latest/batches/list`.

```typescript
// Query: simulationBatchQuerySchema, ../contract/src/features/simulation/simulation-run.schemas.ts:161
interface Query {
  scenarioSetId: string;
  limit?: number;
  cursor?: string;
}
type Response = z.infer<typeof simulationBatchListResponseSchema>; // ../contract/src/features/simulation/simulation-run.schemas.ts:193
```

#### `GET /batches/:batchRunId` · `getApiSimulationRunsBatchesByBatchRunId`

Get the summary of a single batch run, including its completion flag

Permission `scenarios:view`. Declared at `src/transport/simulation-run.rest.ts:118`.

Answers at `/api/simulation-runs/batches/:batchRunId`, `/api/v1/simulation-runs/batches/:batchRunId`; also, undocumented, `/api/simulation-runs/2026-08-07/batches/:batchRunId`, `/api/v1/simulation-runs/2026-08-07/batches/:batchRunId`, `/api/simulation-runs/latest/batches/:batchRunId`, `/api/v1/simulation-runs/latest/batches/:batchRunId`.

```typescript
// Params: batchRunIdParamsSchema, ../contract/src/features/simulation/simulation-run.schemas.ts:171
interface Params {
  batchRunId: string;
}
type Response = z.infer<typeof simulationBatchSummaryRestSchema>; // ../contract/src/features/simulation/simulation-run.schemas.ts:132
```

## tRPC transport

### `scenarios`

Contract `../contract/src/scenario.trpc.ts:203`, router `src/transport/scenario.trpc.ts:40`.

| Procedure                               | Kind         | Gate                                                                                                                                                                                                                                | Input                               | Output                               |
| --------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------ |
| `scenarios.create`                      | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | `scenarioTrpcCreateSchema`          | `scenarioSchema`                     |
| `scenarios.getAll`                      | query        | Permission `scenarios:view`                                                                                                                                                                                                         | `projectSchema`                     | inline                               |
| `scenarios.getById`                     | query        | Permission `scenarios:view`                                                                                                                                                                                                         | `scenarioIdSchema`                  | `scenarioSchema`                     |
| `scenarios.getByIdIncludingArchived`    | query        | Permission `scenarios:view`                                                                                                                                                                                                         | `scenarioIdSchema`                  | inline                               |
| `scenarios.update`                      | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | `scenarioTrpcUpdateSchema`          | `scenarioSchema`                     |
| `scenarios.archive`                     | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | `scenarioIdSchema`                  | `scenarioSchema`                     |
| `scenarios.moveToTestSuite`             | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioSchema`                     |
| `scenarios.duplicate`                   | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioSchema`                     |
| `scenarios.batchArchive`                | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioBatchArchiveResultSchema`   |
| `scenarios.listVersions`                | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `scenarioVersionPageSchema`          |
| `scenarios.getVersion`                  | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `scenarioVersionDetailSchema`        |
| `scenarios.restoreVersion`              | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioSchema`                     |
| `scenarios.run`                         | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | `scenarioTrpcRunSchema`             | `scenarioRunScheduledSchema`         |
| `scenarios.cancelJob`                   | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioCancelJobResultSchema`      |
| `scenarios.cancelBatchRun`              | mutation     | Permission `scenarios:manage`                                                                                                                                                                                                       | inline                              | `scenarioCancelBatchRunResultSchema` |
| `scenarios.getScenarioSetsData`         | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | inline                               |
| `scenarios.getSuiteRunData`             | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationAllSuitesRunDataSchema`   |
| `scenarios.getLastResultSummaries`      | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | inline                               |
| `scenarios.getSuiteRunFreshness`        | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationRunFreshnessSchema`       |
| `scenarios.getScenarioSetRunData`       | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationScenarioSetRunDataSchema` |
| `scenarios.getAllScenarioSetRunData`    | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | inline                               |
| `scenarios.getRunState`                 | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationRunDataSchema`            |
| `scenarios.getScenarioSetBatchRunCount` | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationBatchRunCountSchema`      |
| `scenarios.getScenarioSetBatchHistory`  | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationBatchHistorySchema`       |
| `scenarios.getBatchRunData`             | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationBatchRunDataSchema`       |
| `scenarios.getExternalSetSummaries`     | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | inline                               |
| `scenarios.getAllSuiteRunData`          | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationAllSuitesRunDataSchema`   |
| `scenarios.onSimulationUpdate`          | subscription | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `simulationStreamFrameSchema`        |
| `scenarios.getCodeScenarios`            | query        | Permission `scenarios:view`                                                                                                                                                                                                         | `windowSchema`                      | inline                               |
| `scenarios.getRunTargets`               | query        | Permission `scenarios:view`                                                                                                                                                                                                         | `windowSchema`                      | inline                               |
| `scenarios.getResultsOverview`          | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `resultsOverviewSchema`              |
| `scenarios.getResultAtoms`              | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | `resultAtomsPageSchema`              |
| `scenarios.getRunConfigurations`        | query        | Permission `scenarios:view`                                                                                                                                                                                                         | inline                              | inline                               |
| `scenarios.mintVoiceSession`            | mutation     | Service-authorized: scenarios:create, evaluations:manage; The voice flag and scenarios:create are checked in the app; evaluations:manage only when the call creates an agent, which a finish learns from its verified session token | `voiceSessionMintInputSchema`       | `voiceSessionMintResultSchema`       |
| `scenarios.finishVoiceSession`          | mutation     | Service-authorized: scenarios:create, evaluations:manage; The voice flag and scenarios:create are checked in the app; evaluations:manage only when the call creates an agent, which a finish learns from its verified session token | `voiceSessionFinishInputSchema`     | `voiceSessionFinishResultSchema`     |
| `scenarios.testAgentTurn`               | mutation     | Permission `evaluations:manage`                                                                                                                                                                                                     | `agentApiTestTurnInputSchema`       | `agentTestTurnResultSchema`          |
| `scenarios.testAgentRun`                | mutation     | Permission `scenarios:create`                                                                                                                                                                                                       | `agentApiAgentReferenceInputSchema` | `agentTestRunResultSchema`           |
| `scenarios.testHttpAgent`               | mutation     | Permission `evaluations:manage`                                                                                                                                                                                                     | `httpAgentTestInputSchema`          | `httpProxyResultSchema`              |

```typescript
// scenarios.create
type Input = z.infer<typeof scenarioTrpcCreateSchema>; // ../contract/src/scenario.trpc.ts:121
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.getAll
// Input: projectSchema, ../contract/src/scenario.trpc.ts:76
interface Input {
  projectId: string;
}
// Output: scenarioSchema.array() (inline, ../contract/src/scenario.trpc.ts:211)

// scenarios.getById
// Input: scenarioIdSchema, ../contract/src/scenario.trpc.ts:84
interface Input {
  projectId: string;
  id: string;
}
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.getByIdIncludingArchived
type Input = z.infer<typeof scenarioIdSchema>; // ../contract/src/scenario.trpc.ts:84
// Output: scenarioSchema.nullable() (inline, ../contract/src/scenario.trpc.ts:219)

// scenarios.update
type Input = z.infer<typeof scenarioTrpcUpdateSchema>; // ../contract/src/scenario.trpc.ts:154
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.archive
type Input = z.infer<typeof scenarioIdSchema>; // ../contract/src/scenario.trpc.ts:84
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.moveToTestSuite
// Input: inline, ../contract/src/scenario.trpc.ts:232
interface Input {
  projectId: string;
  scenarioId: string;
  testSuiteId: string | null;
}
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.duplicate
// Input: inline, ../contract/src/scenario.trpc.ts:241
interface Input {
  projectId: string;
  scenarioId: string;
}
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.batchArchive
// Input: inline, ../contract/src/scenario.trpc.ts:245
interface Input {
  projectId: string;
  ids: string[];
}
// Output: scenarioBatchArchiveResultSchema, ../contract/src/scenario.responses.ts:90
interface Output {
  archived: string[];
  failed: {
    id: string;
    error: string;
  }[];
}

// scenarios.listVersions
// Input: inline, ../contract/src/scenario.trpc.ts:251
interface Input {
  projectId: string;
  scenarioId: string;
  limit?: number;
  cursor?: number;
}
type Output = z.infer<typeof scenarioVersionPageSchema>; // ../contract/src/scenario.responses.ts:35

// scenarios.getVersion
// Input: inline, ../contract/src/scenario.trpc.ts:262
interface Input {
  projectId: string;
  scenarioId: string;
  version: number;
}
type Output = z.infer<typeof scenarioVersionDetailSchema>; // ../contract/src/scenario.version.ts:153

// scenarios.restoreVersion
// Input: inline, ../contract/src/scenario.trpc.ts:268
interface Input {
  projectId: string;
  scenarioId: string;
  version: number;
}
type Output = z.infer<typeof scenarioSchema>; // ../contract/src/scenario.ts:199

// scenarios.run
type Input = z.infer<typeof scenarioTrpcRunSchema>; // ../contract/src/scenario.trpc.ts:175
// Output: scenarioRunScheduledSchema, ../contract/src/scenario.responses.ts:76
interface Output {
  scheduled: true;
  setId: string;
  batchRunId: string;
  scenarioRunId: string;
}

// scenarios.cancelJob
// Input: inline, ../contract/src/scenario.trpc.ts:283
interface Input {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
  scenarioRunId: string;
  scenarioId: string;
}
// Output: scenarioCancelJobResultSchema, ../contract/src/scenario.responses.ts:46
interface Output {
  cancelled: boolean;
}

// scenarios.cancelBatchRun
// Input: inline, ../contract/src/scenario.trpc.ts:295
interface Input {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
}
// Output: scenarioCancelBatchRunResultSchema, ../contract/src/scenario.responses.ts:60
interface Output {
  cancelledCount: number;
  skippedCount: number;
}

// scenarios.getScenarioSetsData
// Input: inline, ../contract/src/scenario.trpc.ts:301
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
}
// Output: inline, ../contract/src/scenario.trpc.ts:302
type Output = {
  scenarioSetId: string;
  scenarioCount: number;
  lastRunAt: number;
}[];

// scenarios.getSuiteRunData
// Input: inline, ../contract/src/scenario.trpc.ts:307
interface Input {
  projectId: string;
  scenarioSetId?: string;
  limit?: number;
  cursor?: string;
  sinceTimestamp?: number;
  startDate?: number;
  endDate?: number;
}
type Output = z.infer<typeof simulationAllSuitesRunDataSchema>; // ../contract/src/features/simulation/simulation.ts:350

// scenarios.getLastResultSummaries
// Input: inline, ../contract/src/scenario.trpc.ts:325
interface Input {
  projectId: string;
  scenarioIds?: string[];
  startDate?: number;
  endDate?: number;
}
// Output: simulationLastResultSummarySchema.array() (inline, ../contract/src/scenario.trpc.ts:331)

// scenarios.getSuiteRunFreshness
// Input: inline, ../contract/src/scenario.trpc.ts:348
interface Input {
  projectId: string;
  scenarioSetId?: string;
  startDate?: number;
  endDate?: number;
}
// Output: simulationRunFreshnessSchema, ../contract/src/features/simulation/simulation.ts:385
interface Output {
  lastUpdatedAt: number;
}

// scenarios.getScenarioSetRunData
// Input: inline, ../contract/src/scenario.trpc.ts:354
interface Input {
  projectId: string;
  scenarioSetId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
}
type Output = z.infer<typeof simulationScenarioSetRunDataSchema>; // ../contract/src/features/simulation/simulation.ts:377

// scenarios.getAllScenarioSetRunData
// Input: inline, ../contract/src/scenario.trpc.ts:366
interface Input {
  projectId: string;
  scenarioSetId: string;
  startDate?: number;
  endDate?: number;
}
// Output: simulationRunDataSchema.array() (inline, ../contract/src/scenario.trpc.ts:367)

// scenarios.getRunState
// Input: inline, ../contract/src/scenario.trpc.ts:370
interface Input {
  projectId: string;
  scenarioRunId: string;
}
type Output = z.infer<typeof simulationRunDataSchema>; // ../contract/src/features/simulation/simulation.ts:216

// scenarios.getScenarioSetBatchRunCount
// Input: inline, ../contract/src/scenario.trpc.ts:374
interface Input {
  projectId: string;
  scenarioSetId: string;
  startDate?: number;
  endDate?: number;
}
// Output: simulationBatchRunCountSchema, ../contract/src/features/simulation/simulation.ts:393
interface Output {
  count: number;
}

// scenarios.getScenarioSetBatchHistory
// Input: inline, ../contract/src/scenario.trpc.ts:379
interface Input {
  projectId: string;
  scenarioSetId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
}
type Output = z.infer<typeof simulationBatchHistorySchema>; // ../contract/src/features/simulation/simulation.ts:316

// scenarios.getBatchRunData
// Input: inline, ../contract/src/scenario.trpc.ts:393
interface Input {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
  sinceTimestamp?: number;
  runTimestamps?: Record<string, number>;
}
type Output = z.infer<typeof simulationBatchRunDataSchema>; // ../contract/src/features/simulation/simulation.ts:331

// scenarios.getExternalSetSummaries
// Input: inline, ../contract/src/scenario.trpc.ts:411
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
}
// Output: inline, ../contract/src/scenario.trpc.ts:412
type Output = {
  scenarioSetId: string;
  passedCount: number;
  failedCount: number;
  totalCount: number;
  lastRunTimestamp: number;
}[];

// scenarios.getAllSuiteRunData
// Input: inline, ../contract/src/scenario.trpc.ts:417
interface Input {
  projectId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
}
type Output = z.infer<typeof simulationAllSuitesRunDataSchema>; // ../contract/src/features/simulation/simulation.ts:350

// scenarios.onSimulationUpdate
// Input: inline, ../contract/src/scenario.trpc.ts:433
interface Input {
  projectId: string;
  tabKey?: string;
  tabId?: string;
}
// Output: simulationStreamFrameSchema, ../contract/src/features/simulation/simulation.ts:408
interface Output {
  event: unknown;
  timestamp?: number;
}

// scenarios.getCodeScenarios
// Input: windowSchema, ../contract/src/scenario.trpc.ts:197
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
}
// Output: inline, ../contract/src/scenario.trpc.ts:448
type Output = {
  key: string;
  name: string;
}[];

// scenarios.getRunTargets
type Input = z.infer<typeof windowSchema>; // ../contract/src/scenario.trpc.ts:197
// Output: runTargetSchema.array() (inline, ../contract/src/scenario.trpc.ts:456)

// scenarios.getResultsOverview
// Input: inline, ../contract/src/scenario.trpc.ts:467
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
  scenarioIds?: string[];
  labels?: string[];
  testSuiteIds?: string[];
  scenarioSetIds?: string[];
  targetKeys?: string[];
  outcome?: "passed" | "failed" | "not_scored" | "pending";
  groupBy: "plan" | "scenario" | "target" | "none";
}
type Output = z.infer<typeof resultsOverviewSchema>; // ../contract/src/scenario.responses.ts:194

// scenarios.getResultAtoms
// Input: z.object({ ...resultsFilterSchema.shape, limit: z.number().int().min(1).max(MAX_ATOM_PAGE… (inline, ../contract/src/scenario.trpc.ts:484)
type Output = z.infer<typeof resultAtomsPageSchema>; // ../contract/src/scenario.responses.ts:145

// scenarios.getRunConfigurations
// Input: inline, ../contract/src/scenario.trpc.ts:498
interface Input {
  projectId: string;
  startDate?: number;
  endDate?: number;
  limit?: number;
}
// Output: runConfigurationEntrySchema.array() (inline, ../contract/src/scenario.trpc.ts:505)

// scenarios.mintVoiceSession
type Input = z.infer<typeof voiceSessionMintInputSchema>; // ../contract/src/voice/voice-session.schemas.ts:20
type Output = z.infer<typeof voiceSessionMintResultSchema>; // ../contract/src/voice/voice-session.schemas.ts:73

// scenarios.finishVoiceSession
type Input = z.infer<typeof voiceSessionFinishInputSchema>; // ../contract/src/voice/voice-session.schemas.ts:52
type Output = z.infer<typeof voiceSessionFinishResultSchema>; // ../contract/src/voice/voice-session.schemas.ts:90

// scenarios.testAgentTurn
// Input: agentApiTestTurnInputSchema, ../../agent/contract/src/agent.schemas.ts:50
interface Input {
  id: string;
  projectId: string;
  message: string;
  params?: Record<string, string | number | boolean>;
}
// Output: agentTestTurnResultSchema, ../../agent/contract/src/agent.queries.ts:250
interface Output {
  output: unknown;
  durationMs: number;
  instance: {
    hostname: string;
    label: string | null;
  } | null;
}

// scenarios.testAgentRun
// Input: agentApiAgentReferenceInputSchema, ../../agent/contract/src/agent.schemas.ts:38
interface Input {
  projectId: string;
  agentId: string;
}
// Output: agentTestRunResultSchema, ../../agent/contract/src/agent.queries.ts:262
interface Output {
  scenarioRunId: string;
  batchRunId: string;
  setId: string;
}

// scenarios.testHttpAgent
type Input = z.infer<typeof httpAgentTestInputSchema>; // ../../agent/contract/src/agent.commands.ts:33
type Output = z.infer<typeof httpProxyResultSchema>; // ../../agent/contract/src/agent.queries.ts:284
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `scenario_lifecycle` (aggregate `scenario`)

Declared at `src/eventing/scenario-lifecycle.pipeline.ts:34`. Events: `scenarioCreatedEventSchema`, `simulationSetCreatedEventSchema`.

| Kind    | Name                         | Handles | Declared at                                      |
| ------- | ---------------------------- | ------- | ------------------------------------------------ |
| command | `recordScenarioCreated`      | –       | `src/eventing/scenario-lifecycle.pipeline.ts:41` |
| command | `recordSimulationSetCreated` | –       | `src/eventing/scenario-lifecycle.pipeline.ts:42` |

### Pipeline `scenario_trace_erasure` (aggregate `scenario_trace_erasure`)

Declared at `src/eventing/scenario-trace-erasure.pipeline.ts:202`. Events: `scenarioTraceRunsFoundEventSchema`, `scenarioTraceRowsErasedEventSchema`, `scenarioTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                           |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/scenario-trace-erasure.pipeline.ts:212` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/scenario-trace-erasure.pipeline.ts:213` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/scenario-trace-erasure.pipeline.ts:214` |
| retention       | `≈ retention`                | –                                                                    | `src/eventing/scenario-trace-erasure.pipeline.ts:211` |

### Pipeline `simulation_processing` (aggregate `simulation_run`)

Declared at `src/eventing/simulation-processing.pipeline.ts:127`. Events: `SimulationRunQueuedEventSchema`, `SimulationRunStartedEventSchema`, `SimulationMessageSnapshotEventSchema`, `SimulationRunFinishedEventSchema`, `SimulationRunEvaluatedEventSchema`, `SimulationTextMessageStartEventSchema`, `SimulationTextMessageEndEventSchema`, `SimulationRunMetricsComputedEventSchema`, `SimulationRunCancelRequestedEventSchema`, `SimulationRunAgentInstanceRecordedEventSchema`, `SimulationRunCutAtLimitRecordedEventSchema`, `SimulationRunHooksRecordedEventSchema`, `SimulationRunRedTeamReportRecordedEventSchema`, `SimulationRunDeletedEventSchema`, `SimulationSetArchivedEventSchema`.

| Kind                       | Name                                                                                    | Handles                                                                                                                                                                                                                                                                                           | Declared at                                          |
| -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| command                    | –                                                                                       | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:210` |
| command                    | `startRun`                                                                              | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:215` |
| command                    | `messageSnapshot`                                                                       | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:216` |
| command                    | `textMessageStart`                                                                      | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:217` |
| command                    | `textMessageEnd`                                                                        | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:218` |
| command                    | –                                                                                       | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:219` |
| command                    | –                                                                                       | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:224` |
| command                    | `cancelRun`                                                                             | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:229` |
| command                    | `deleteRun`                                                                             | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:230` |
| command                    | `recordAgentInstance`                                                                   | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:231` |
| command                    | `recordCutAtLimit`                                                                      | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:232` |
| command                    | `recordHooks`                                                                           | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:233` |
| command                    | `recordRedTeamReport`                                                                   | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:234` |
| command                    | –                                                                                       | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:235` |
| process manager            | `≈ deps.scenarioRunExecution.name`                                                      | ≈ applier `deps.scenarioRunExecution.process`                                                                                                                                                                                                                                                     | `src/eventing/simulation-processing.pipeline.ts:208` |
| process manager            | `≈ deps.scenarioEvaluations.name`                                                       | ≈ applier `deps.scenarioEvaluations.process`                                                                                                                                                                                                                                                      | `src/eventing/simulation-processing.pipeline.ts:209` |
| subscriber                 | `snapshotUpdateBroadcast`                                                               | `lw.simulation_run.queued`, `lw.simulation_run.started`, `lw.simulation_run.message_snapshot`, `lw.simulation_run.text_message_end`, `lw.simulation_run.finished`, `lw.simulation_run.evaluated`, `lw.simulation_run.deleted`, `lw.simulation_run.cancel_requested` from [scenario](../README.md) | `src/eventing/simulation-processing.pipeline.ts:157` |
| subscriber                 | `traceMetricsSync`                                                                      | `lw.simulation_run.finished` from [scenario](../README.md)                                                                                                                                                                                                                                        | `src/eventing/simulation-processing.pipeline.ts:161` |
| peer subscriber            | `traceSpanMetricsSync`                                                                  | `lw.obs.trace.span_received` from [trace](../../trace/README.md)                                                                                                                                                                                                                                  | `src/eventing/simulation-processing.pipeline.ts:165` |
| peer subscriber            | `traceSpanMetricsLateSync`                                                              | `lw.obs.trace.span_received` from [trace](../../trace/README.md)                                                                                                                                                                                                                                  | `src/eventing/simulation-processing.pipeline.ts:187` |
| event admission            | `≈ admitEventsOfKeptTraces(deps.erasedTraces)`                                          | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:150` |
| ClickHouse fold projection | `≈ SimulationRunStateFoldProjection.create({ store: deps.simulationRunStore })`         | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:151` |
| ClickHouse map projection  | `≈ SimulationRunMetricsMapProjection.create({ store: deps.simulationRunMetricsStore })` | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:154` |
| lane aliases               | `≈ mainSimulationLaneAliases({ evaluationsProcess: deps.scenarioEvaluations.name })`    | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:249` |
| retention                  | `≈ deps.retention`                                                                      | –                                                                                                                                                                                                                                                                                                 | `src/eventing/simulation-processing.pipeline.ts:252` |

### Tasks

Run by the tasks process, before serve.

| Task                             | Class                            | Declared at                                          |
| -------------------------------- | -------------------------------- | ---------------------------------------------------- |
| `scenario-run-metrics-recompute` | `RunMetricsRecomputeTask`        | `src/tasks/run-metrics-recompute.task.ts:36`         |
| `scenario-redact-stored-errors`  | `ScenarioRedactStoredErrorsTask` | `src/tasks/scenario-redact-stored-errors.task.ts:11` |

## Configuration

| Kind   | Leaf                                                  | Environment variable                      | Declared at                              |
| ------ | ----------------------------------------------------- | ----------------------------------------- | ---------------------------------------- |
| secret | `voiceSessionSigning`                                 | `CREDENTIALS_SECRET`                      | `src/app/scenario.app.ts:311`            |
| secret | `voiceSessionSigningFallback`                         | `NEXTAUTH_SECRET`                         | `src/app/scenario.app.ts:312`            |
| secret | `nlpInternal`                                         | `LANGWATCH_NLP_INTERNAL_SECRET`           | `src/app/scenario.app.ts:314`            |
| config | `langwatchEndpoint`                                   | `LANGWATCH_ENDPOINT`                      | `../contract/src/scenario.config.ts:96`  |
| config | `voicePublicBaseUrl`                                  | `VOICE_PUBLIC_BASE_URL`                   | `../contract/src/scenario.config.ts:98`  |
| config | `voiceTunnel`                                         | `VOICE_TUNNEL`                            | `../contract/src/scenario.config.ts:100` |
| config | `isSaas`                                              | `IS_SAAS`                                 | `../contract/src/scenario.config.ts:102` |
| config | `nodeEnvironment`                                     | `NODE_ENV`                                | `../contract/src/scenario.config.ts:104` |
| config | `voiceWorkerOnly`                                     | `VOICE_WORKER_ONLY`                       | `../contract/src/scenario.config.ts:106` |
| config | `consumedResourceClasses`                             | `SCENARIO_CONSUMED_RESOURCE_CLASSES`      | `../contract/src/scenario.config.ts:108` |
| config | `slotBudget`                                          | `SCENARIO_SLOT_BUDGET`                    | `../contract/src/scenario.config.ts:110` |
| config | `generateTimeoutMs`                                   | `SCENARIO_GENERATE_TIMEOUT_MS`            | `../contract/src/scenario.config.ts:112` |
| config | `voiceCallMaxSeconds`                                 | `VOICE_CALL_MAX_SECONDS`                  | `../contract/src/scenario.config.ts:114` |
| config | `voiceRunsMaxConcurrent`                              | `VOICE_RUNS_MAX_CONCURRENT`               | `../contract/src/scenario.config.ts:116` |
| config | `allowLoopbackVoiceProviders`                         | `VOICE_UNSAFE_ALLOW_LOOPBACK_PROVIDERS`   | `../contract/src/scenario.config.ts:121` |
| config | `blockLocalHttpCalls`                                 | `BLOCK_LOCAL_HTTP_CALLS`                  | `../contract/src/scenario.config.ts:122` |
| config | `allowedProxyHosts`                                   | `ALLOWED_PROXY_HOSTS`                     | `../contract/src/scenario.config.ts:123` |
| config | `defaultModel`                                        | `LANGWATCH_DEFAULT_MODEL`                 | `../contract/src/scenario.config.ts:124` |
| config | `nlpServiceUrl`                                       | `LANGWATCH_NLP_SERVICE`                   | `../contract/src/scenario.config.ts:126` |
| config | `nlpCodeBlockTimeoutSeconds`                          | `NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS` | `../contract/src/scenario.config.ts:128` |
| config | `publicBaseUrl`                                       | `BASE_HOST`                               | `../contract/src/scenario.config.ts:130` |
| config | `rawSocketPort`                                       | `VOICE_WS_PORT`                           | `../contract/src/scenario.config.ts:132` |
| config | `goRunnerPath`                                        | `SCENARIO_GO_RUNNER_PATH`                 | `../contract/src/scenario.config.ts:134` |
| config | `nlpTimeouts.maxTimeoutMs`                            | `NLP_FETCH_MAX_TIMEOUT_MS`                | `../contract/src/scenario.config.ts:137` |
| config | `childParentEnvironment.path`                         | `PATH`                                    | `../contract/src/scenario.config.ts:140` |
| config | `childParentEnvironment.home`                         | `HOME`                                    | `../contract/src/scenario.config.ts:141` |
| config | `childParentEnvironment.user`                         | `USER`                                    | `../contract/src/scenario.config.ts:142` |
| config | `childParentEnvironment.shell`                        | `SHELL`                                   | `../contract/src/scenario.config.ts:143` |
| config | `childParentEnvironment.lang`                         | `LANG`                                    | `../contract/src/scenario.config.ts:144` |
| config | `childParentEnvironment.lcAll`                        | `LC_ALL`                                  | `../contract/src/scenario.config.ts:145` |
| config | `childParentEnvironment.term`                         | `TERM`                                    | `../contract/src/scenario.config.ts:146` |
| config | `childParentEnvironment.nodeCompileCache`             | `NODE_COMPILE_CACHE`                      | `../contract/src/scenario.config.ts:147` |
| config | `childParentEnvironment.corepackEnableDownloadPrompt` | `COREPACK_ENABLE_DOWNLOAD_PROMPT`         | `../contract/src/scenario.config.ts:148` |
| config | `childParentEnvironment.nodeExtraCaCerts`             | `NODE_EXTRA_CA_CERTS`                     | `../contract/src/scenario.config.ts:149` |
| config | `childParentEnvironment.logSettings`                  | `LOG_LEVEL`                               | `../contract/src/scenario.config.ts:151` |

<!-- readme:generated:end -->
