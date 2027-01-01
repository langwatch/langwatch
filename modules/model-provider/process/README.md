# @langwatch/model-provider-process

The server half of [model-provider](../README.md). Model providers: the providers configured per project and organisation, which one serves a model, and cost estimates.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("model-provider").withRepositories(modelProviderRepositories).withChannels(modelProviderChannels).withApi(ModelProviderModule).withTransports(modelProviderRest, modelDefaultsRest, playgroundRest, modelProviderTrpcTransport, llmModelCostTrpcTransport, translateTrpcTransport, privateModelEndpointTrpcTransport).withEventing(modelProviderPlatformSpendEventing).provideMiddlewareContext(…).withTasks(…).withMigrations(…)`, `src/model-provider.module.ts:32`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`ModelProviderApi`)

Callable model-provider operations shared by process peers after composition.

Peers call these through the token, declared at `../contract/src/model-provider.api.ts:262`; nothing else in this package is public.

#### `estimateCost`

```typescript
estimateCost(input: ModelCostEstimateInput): number;
```

#### `listForProject`

```typescript
listForProject(input: ModelProviderListProjectInput): Promise<ModelProviderSummary[]>;
```

#### `findAllAccessibleForProject`

Every saved row in the project's scope chain, unfiltered and keys masked; empty for a missing project.

```typescript
findAllAccessibleForProject(input: ModelProviderListProjectInput): Promise<ModelProviderSummary[]>;
```

#### `listForOrganization`

```typescript
listForOrganization(input: ModelProviderListOrganizationInput): Promise<ModelProviderSummary[]>;
```

#### `getForProject`

```typescript
getForProject(input: ModelProviderListProjectInput & { provider?: string }): Promise<Record<string, ModelProviderSummary>>;
```

#### `findProviderForProject`

```typescript
findProviderForProject(input: { projectId: string; provider: string; }): Promise<ModelProvider | null>;
```

#### `findRowServingModel`

```typescript
findRowServingModel(input: { projectId: string; provider: string; model: string; }): Promise<ModelProvider | null>;
```

#### `getExecutionProviders`

```typescript
getExecutionProviders(input: ModelProviderListProjectInput): Promise<Record<string, ModelProviderExecution>>;
```

#### `listForProjectWithServedModels`

`listForProject`, each row carrying the bare ids its provider's own model list answers with (cached per credential), or null when the provider was not asked or did not answer.

```typescript
listForProjectWithServedModels(input: ModelProviderListProjectInput): Promise<ModelProviderWithServedModels[]>;
```

#### `prepareExecution`

```typescript
prepareExecution(input: ModelProviderExecutionPrepareInput): Promise<ModelProviderExecutionParameters>;
```

#### `prepareLangevalsExecution`

The parameters langevals calls `model` with, and the headers to post to langevals with. A call whose base URL host is bound goes through nlpgo's proxy (ADR-203); any other is unchanged.

```typescript
prepareLangevalsExecution(input: ModelProviderExecutionPrepareInput): Promise<LangevalsModelCall>;
```

#### `prepareEvaluatorModelEnv`

The `X_LITELLM_*` (or `X_LITELLM_EMBEDDINGS_*`) block an evaluator calls `model` with, and the headers to post to langevals with; throws `EvaluatorConfigError` when the provider is unconfigured, disabled or does not serve the model.

```typescript
prepareEvaluatorModelEnv(input: ModelProviderEvaluatorModelEnvInput): Promise<ModelProviderEvaluatorModelEnv>;
```

#### `assertEvaluatorModelEnabled`

Throws the `EvaluatorConfigError` `prepareEvaluatorModelEnv` throws for a judge `model` whose provider is unconfigured, disabled or does not serve it. A caller that already read the project's `providers` passes them, so that they are not read again.

```typescript
assertEvaluatorModelEnabled(input: { projectId: string; model: string; providers?: Readonly<Record<string, ModelProviderExecution>>; }): Promise<void>;
```

#### `generateStructured`

Resolves a feature's configured model and returns schema-validated structured data.

```typescript
generateStructured(input: ModelProviderStructuredGenerationInput): Promise<unknown>;
```

#### `judgeStructured`

One judge verdict (ADR-236): the object parsed by `schema`, the usage, the model and the cost priced by the project's rules then the catalogue. Media to a text-only model refuses as `model_input_unsupported`; a provider or schema failure as `ai_call_failed`.

```typescript
judgeStructured(input: ModelProviderJudgeStructuredInput<Schema>): Promise<ModelProviderJudgeStructuredResult<z.infer<Schema>>>;
```

#### `generateText`

Runs a feature's plain-text completion on its configured model. Throws `ModelNotConfiguredError` when nothing resolves, `AiCallFailedError` when the provider fails.

```typescript
generateText(input: ModelProviderTextGenerationInput): Promise<{ text: string }>;
```

#### `embedTexts`

Embeds texts with a feature's configured embeddings model, in calls of 100, 4 in flight. Throws `ModelNotConfiguredError` when nothing resolves, `AiCallFailedError` when it fails, and `EmbeddingsSpentError` (that failure plus its cost) when priced batches answered first.

```typescript
embedTexts(input: ModelProviderEmbeddingInput): Promise<ModelProviderEmbeddingResult>;
```

#### `runPlaygroundCompletion`

Streams one browser playground completion through the configured execution proxy.

```typescript
runPlaygroundCompletion(input: ModelProviderPlaygroundRequest): Promise<ModelProviderPlaygroundCompletion>;
```

#### `upsert`

Stores or replaces a provider row and answers it with its credentials masked.

```typescript
upsert(input: ModelProviderWriteRequest, by: ModelProviderCaller): Promise<ModelProviderSave>;
```

#### `upsertUnattributed`

The write a key makes, which names no person to authorize it against: the permission the door asked at the project (or, with no project, the organization) is the whole gate. Answers the row with its credentials masked.

```typescript
upsertUnattributed(input: ModelProviderWriteRequest & { requestedBy: ModelProviderRequester }): Promise<ModelProviderSave>;
```

#### `createUnattributed`

Adds a row a key asks for, never writing over one the organization already holds.

```typescript
createUnattributed(input: ModelProviderCreateRequest): Promise<ModelProviderSave>;
```

#### `delete`

```typescript
delete(input: ModelProviderDeleteRequest, by: ModelProviderCaller): Promise<void>;
```

#### `validateApiKey`

Probes a credential the caller supplied, after checking they may write the tenant they named. Nothing downstream re-authorizes: the probe goes straight to the provider with those keys, so this check IS the authorization.

```typescript
validateApiKey(input: ModelProviderCredentialProbeRequest, by: ModelProviderCaller): Promise<ModelProviderCredentialVerdict>;
```

#### `validateStoredKey`

Probes the stored (or environment-fed) credential against a base URL.

```typescript
validateStoredKey(input: ModelProviderStoredCredentialProbeRequest, by: ModelProviderCaller): Promise<ModelProviderCredentialVerdict>;
```

#### `startCodexDeviceSignIn`

Starts the project's one live device sign-in, bound to `by` (ADR-002).

```typescript
startCodexDeviceSignIn(input: Readonly<{ projectId: string }>, by: ModelProviderCaller): Promise<ModelProviderCodexDeviceSignIn>;
```

#### `completeCodexDeviceSignIn`

Polls the starter's sign-in; saves only when the approver is the starter (ADR-002).

```typescript
completeCodexDeviceSignIn(input: ModelProviderCodexSignInCompletionInput, by: ModelProviderCaller): Promise<ModelProviderCodexSignInCompletion>;
```

#### `testConnection`

```typescript
testConnection(input: ModelProviderTestConnectionRequest, by: ModelProviderCaller): Promise<ModelProviderCredentialVerdict>;
```

#### `getCodexStatus`

```typescript
getCodexStatus(input: ModelProviderCodexStatusInput): Promise<ModelProviderCodexStatus>;
```

#### `refreshCodexForGateway`

```typescript
refreshCodexForGateway(input: ModelProviderCodexGatewayRefreshInput): Promise<ModelProviderCodexGatewayRefresh>;
```

#### `isManagedProvider`

```typescript
isManagedProvider(input: { organizationId: string; provider: string }): boolean;
```

#### `getDefaultSnapshot`

```typescript
getDefaultSnapshot(input: ModelDefaultSnapshotRequest, by: ModelProviderCaller): Promise<ModelDefaultSnapshot>;
```

#### `getDefaultSnapshotUnattributed`

The same snapshot read as nobody, for a project credential that names no person. What a snapshot shows is filtered by what its reader may see, and there is no reader here.

```typescript
getDefaultSnapshotUnattributed(input: ModelDefaultSnapshotRequest): Promise<ModelDefaultSnapshot>;
```

#### `getInheritedValues`

```typescript
getInheritedValues(input: { projectId: string; scopes: ModelDefaultScope[]; excludeConfigId?: string; }): Promise<ModelDefaultInheritedValues>;
```

#### `findResolvedDefault`

```typescript
findResolvedDefault(input: ModelDefaultResolveInput): Promise<ModelDefaultEffective | null>;
```

#### `resolveModelForFeature`

```typescript
resolveModelForFeature(input: ModelDefaultResolveInput): Promise<ModelProviderResolution>;
```

#### `resolveDecisionModel`

What the project's Instant Evals run on, or `model` when a caller picked one: LangWatch's classifier, or the organization's own decision model with its key. One that cannot run answers `own_unavailable`, never `langwatch`; a non-decision model id is ignored (ADR-182).

```typescript
resolveDecisionModel(input: { projectId: string; model?: string; }): Promise<DecisionModelResolution>;
```

#### `listDecisionModelsForProject`

The decision models this project may be offered, hosted first; see `resolveDecisionModel`.

```typescript
listDecisionModelsForProject(input: { projectId: string; }): Promise<readonly DecisionModelChoice[]>;
```

#### `listDecisionModelsForScopes`

The decision models a Default models config on these scopes may hold, hosted first: an own one only when it runs from every scope's own chain. Scopes outside the project's organization are refused.

```typescript
listDecisionModelsForScopes(input: { projectId: string; scopes: readonly ModelDefaultScope[]; }): Promise<readonly BuiltInModel[]>;
```

#### `findAlternateModel`

```typescript
findAlternateModel(input: { projectId: string; featureKey: string; skipFromScope: ModelProviderResolution["scope"]; }): Promise<ModelProviderAlternateResolution>;
```

#### `setDefault`

```typescript
setDefault(input: ModelDefaultAssignmentRequest, by: ModelProviderCaller): Promise<void>;
```

#### `saveDefaultConfig`

```typescript
saveDefaultConfig(input: ModelDefaultConfigWriteRequest, by: ModelProviderCaller): Promise<ModelDefaultConfig>;
```

#### `assertApiKeyMayWriteDefaultScopes`

```typescript
assertApiKeyMayWriteDefaultScopes(input: ModelDefaultApiKeyScopeCheck): Promise<void>;
```

#### `findDefaultConfig`

```typescript
findDefaultConfig(input: { id: string }): Promise<ModelDefaultConfig | null>;
```

#### `deleteDefaultConfig`

```typescript
deleteDefaultConfig(input: ModelDefaultDeleteRequest, by: ModelProviderCaller): Promise<void>;
```

#### `listCosts`

```typescript
listCosts(input: ModelCostListInput): Promise<ModelCost[]>;
```

#### `listCostsWithCatalogue`

Stored rules, most specific first, then every static catalogue rate: main's listing.

```typescript
listCostsWithCatalogue(input: ModelCostListInput): Promise<ModelCostListRow[]>;
```

#### `findModelLimits`

The registry's context-window and output ceilings, or null when it names no such model.

```typescript
findModelLimits(input: { model: string }): ModelLimits | null;
```

#### `previewCostRuleMatchingSpans`

What a cost rule the caller is still typing would match, over the recent window.

```typescript
previewCostRuleMatchingSpans(input: ModelCostPreviewRequest, options?: { authorization?: Authorization }): Promise<CostRuleMatchingSpansPreview>;
```

#### `upsertCost`

```typescript
upsertCost(input: ModelCostWriteRequest, by: ModelProviderCaller): Promise<ModelCost>;
```

#### `deleteCost`

```typescript
deleteCost(input: ModelCostDeleteRequest, by: ModelProviderCaller): Promise<void>;
```

#### `translate`

```typescript
translate(input: TranslateInput): Promise<TranslateOutput>;
```

#### `applyCodexCodingDefaults`

```typescript
applyCodexCodingDefaults(input: { scopes: readonly ModelDefaultScope[] }, by: ModelProviderCaller): Promise<void>;
```

#### `platformProviderChain`

The providers this deployment holds its own keys for, in dispatch order (ADR-156 section 8); empty where it holds none. Asked by a peer dispatching on LangWatch's behalf — the gateway, for a license's managed key.

```typescript
platformProviderChain(): Promise<PlatformProviderEntry[]>;
```

#### `countEnabledInScopes`

Enabled providers attached to any of the scopes; main's personal-key eligibility count.

```typescript
countEnabledInScopes(input: { scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[]; }): Promise<number>;
```

#### `findEnabledProviderKeysInScopes`

The distinct provider keys of those same providers; main's aiTools provider availability.

```typescript
findEnabledProviderKeysInScopes(input: { scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[]; }): Promise<string[]>;
```

#### `countInOrganization`

How many of these providers sit on the organization, its teams or its projects.

```typescript
countInOrganization(input: { organizationId: string; modelProviderIds: readonly string[]; }): Promise<number>;
```

#### `countUsage`

```typescript
countUsage(input: { organizationIds: readonly string[] }): Promise<ModelProviderUsageCount>;
```

#### `countDefaultsByModel`

Default model configs that name one of the models, across every organization.

```typescript
countDefaultsByModel(input: { models: readonly string[] }): Promise<ModelDefaultModelCount[]>;
```

#### `findOpsFactsForOrganization`

Every row of the organization, at any of its scopes, as staff investigation reads it.

```typescript
findOpsFactsForOrganization(input: { organizationId: string }): Promise<ModelProviderOpsFacts[]>;
```

#### `getCustomKeys`

One row's decrypted custom keys, for a peer with no session to authorize with (the gateway's signed webhook and voice reconciler). Throws `ModelProviderNotFoundError` for an unknown id and `ModelProviderCustomKeysMissingError` for a row that stores none.

```typescript
getCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys>;
```

#### `getGatewayCustomKeys`

The keys the AI gateway runs a row with: its stored keys, plus for a managed Bedrock organization the customer role's session and private endpoint (as the runtime endpoint key).

```typescript
getGatewayCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys>;
```

#### `getGatewayKeysEpoch`

Names the window the organization's minted managed sessions belong to, so the gateway's config version moves before a session expires. Empty for an organization with none.

```typescript
getGatewayKeysEpoch(input: { organizationId: string }): string;
```

#### `privateEndpointBindingsForOrganization`

The organization's hostname bindings in the wire shape nlpgo and the gateway read; empty when it has none. Only model calls send these: never HTTP blocks, webhooks or agent targets.

```typescript
privateEndpointBindingsForOrganization(input: { organizationId: string; }): Promise<PrivateEndpointBindingWire[]>;
```

#### `privateEndpointBindingsForProject`

The same, for the organization a project belongs to; empty for an unknown project.

```typescript
privateEndpointBindingsForProject(input: { projectId: string; }): Promise<PrivateEndpointBindingWire[]>;
```

#### `privateEndpointScopeForProject`

Whether the project's organization has a bound private endpoint, and which organization. With `organizationIds`, any other organization is unbound without reading its bindings, and an unbound answer for a listed one names it.

```typescript
privateEndpointScopeForProject(input: { projectId: string; organizationIds?: readonly string[] | undefined; }): Promise<PrivateEndpointScope>;
```

#### `privateEndpointsHeadersForProject`

A project's bindings for nlpgo (ADR-203), signed for it, plus the project id; valid for `ttlSeconds` (default 15 min). Empty when nothing is bound; throws `private_model_endpoints_unavailable` when bindings exist and no signing key is set.

```typescript
privateEndpointsHeadersForProject(input: { projectId: string; ttlSeconds?: number | undefined; }): Promise<PrivateEndpointsHeaders>;
```

#### `listPrivateEndpointsForOrganization`

The organization's endpoints and bound hostnames, never their addresses.

```typescript
listPrivateEndpointsForOrganization(input: { organizationId: string; }): Promise<OrganizationPrivateModelEndpoint[]>;
```

#### `bindPrivateEndpointHostname`

Binds a hostname to one of the organization's own endpoints; another's is not found.

```typescript
bindPrivateEndpointHostname(input: PrivateModelEndpointBindInput, by: ModelProviderCaller): Promise<PrivateModelEndpointBinding>;
```

#### `rebindPrivateEndpointHostname`

```typescript
rebindPrivateEndpointHostname(input: PrivateModelEndpointRebindInput): Promise<PrivateModelEndpointBinding>;
```

#### `unbindPrivateEndpointHostname`

```typescript
unbindPrivateEndpointHostname(input: PrivateModelEndpointUnbindInput): Promise<{ id: string }>;
```

#### `listPrivateEndpointsForStaff`

Ops: one organization's endpoints with their addresses.

```typescript
listPrivateEndpointsForStaff(input: { organizationId: string; }): Promise<StaffPrivateModelEndpoint[]>;
```

#### `registerPrivateEndpoint`

```typescript
registerPrivateEndpoint(input: PrivateModelEndpointRegisterInput, by: ModelProviderCaller): Promise<StaffPrivateModelEndpoint>;
```

#### `updatePrivateEndpoint`

```typescript
updatePrivateEndpoint(input: PrivateModelEndpointUpdateInput): Promise<StaffPrivateModelEndpoint>;
```

#### `removePrivateEndpoint`

Removes the endpoint and every binding to it.

```typescript
removePrivateEndpoint(input: PrivateModelEndpointRemoveInput): Promise<{ id: string }>;
```

## REST transport

### `modelDefaultsRest`

|             |                                                      |
| ----------- | ---------------------------------------------------- |
| Declared at | `src/transport/model-defaults.rest.ts:53`            |
| Base URL    | `/api/model-defaults`, twin `/api/v1/model-defaults` |
| Addressing  | dated                                                |
| Credential  | project                                              |
| Versions    | `2026-08-07`                                         |

#### `GET /` · `getApiModelDefaults`

Snapshot of the default-model cascade for this project: effective resolution per role, plus the configs the caller can read.

Permission `project:view`. Declared at `src/transport/model-defaults.rest.ts:57`.

Answers at `/api/model-defaults`, `/api/v1/model-defaults`; also, undocumented, `/api/model-defaults/2026-08-07`, `/api/v1/model-defaults/2026-08-07`, `/api/model-defaults/latest`, `/api/v1/model-defaults/latest`.

```typescript
type Response = z.infer<typeof apiResponseModelDefaultsSchema>; // ../contract/src/model-provider-rest.schemas.ts:230
```

#### `POST /` · `postApiModelDefaults`

Create a default-model config attached to one or more scopes. JSON keys may be roles (DEFAULT, FAST, LANGY, EMBEDDINGS, INSTANT_EVALS) or registered feature keys. On a scope that already has a config, the new one replaces it but keeps each key the old one set and this one leaves out (with several scopes, only a key every scope sets to the same model); any other missing key inherits from a higher scope. A kept key whose model that role or feature no longer allows is dropped.

Permission `project:manage`. Declared at `src/transport/model-defaults.rest.ts:97`.

Answers at `/api/model-defaults`, `/api/v1/model-defaults`; also, undocumented, `/api/model-defaults/2026-08-07`, `/api/v1/model-defaults/2026-08-07`, `/api/model-defaults/latest`, `/api/v1/model-defaults/latest`.

```typescript
// Body: createModelDefaultConfigInputSchema, ../contract/src/model-provider-rest.schemas.ts:172
interface Body {
  config: Record<string, string>;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
// Response: apiResponseConfigCreatedSchema, ../contract/src/model-provider-rest.schemas.ts:239
interface Response {
  id: string;
}
```

#### `PUT /:id` · `putApiModelDefaultsById`

Update a config's JSON payload and/or its scope attachments. Sending `scopes: []` deletes the config.

Permission `project:manage`. Declared at `src/transport/model-defaults.rest.ts:127`.

Answers at `/api/model-defaults/:id`, `/api/v1/model-defaults/:id`; also, undocumented, `/api/model-defaults/2026-08-07/:id`, `/api/v1/model-defaults/2026-08-07/:id`, `/api/model-defaults/latest/:id`, `/api/v1/model-defaults/latest/:id`.

```typescript
// Params: modelDefaultsRestParamsSchema, ../contract/src/model-provider-rest.schemas.ts:157
interface Params {
  id: string;
}
// Body: updateModelDefaultConfigInputSchema, ../contract/src/model-provider-rest.schemas.ts:187
interface Body {
  config?: Record<string, string>;
  scopes?: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
// Response: inline, src/transport/model-defaults.rest.ts:132
type Response = unknown;
```

#### `DELETE /:id` · `deleteApiModelDefaultsById`

Delete a default-model config. Scope attachments cascade.

Permission `project:manage`. Declared at `src/transport/model-defaults.rest.ts:162`.

Answers at `/api/model-defaults/:id`, `/api/v1/model-defaults/:id`; also, undocumented, `/api/model-defaults/2026-08-07/:id`, `/api/v1/model-defaults/2026-08-07/:id`, `/api/model-defaults/latest/:id`, `/api/v1/model-defaults/latest/:id`.

```typescript
type Params = z.infer<typeof modelDefaultsRestParamsSchema>; // ../contract/src/model-provider-rest.schemas.ts:157
// Response: inline, src/transport/model-defaults.rest.ts:166
type Response = unknown;
```

### `modelProviderRest`

|             |                                                        |
| ----------- | ------------------------------------------------------ |
| Declared at | `src/transport/model-provider.rest.ts:44`              |
| Base URL    | `/api/model-providers`, twin `/api/v1/model-providers` |
| Addressing  | dated                                                  |
| Credential  | project                                                |
| Versions    | `2026-08-07`                                           |

#### `GET /` · `getApiModelProviders`

List all model providers for a project with masked API keys

Permission `project:view`. Declared at `src/transport/model-provider.rest.ts:49`.

Answers at `/api/model-providers`, `/api/v1/model-providers`; also, undocumented, `/api/model-providers/2026-08-07`, `/api/v1/model-providers/2026-08-07`, `/api/model-providers/latest`, `/api/v1/model-providers/latest`.

```typescript
type Response = z.infer<typeof apiResponseModelProvidersSchema>; // ../contract/src/model-provider-rest.schemas.ts:78
```

#### `PUT /:provider` · `putApiModelProvidersByProvider`

Create or update a model provider

Permission `project:update`. Declared at `src/transport/model-provider.rest.ts:64`.

Answers at `/api/model-providers/:provider`, `/api/v1/model-providers/:provider`; also, undocumented, `/api/model-providers/2026-08-07/:provider`, `/api/v1/model-providers/2026-08-07/:provider`, `/api/model-providers/latest/:provider`, `/api/v1/model-providers/latest/:provider`.

```typescript
// Params: modelProviderRestParamsSchema, ../contract/src/model-provider-rest.schemas.ts:22
interface Params {
  provider: string;
}
type Body = z.infer<typeof updateModelProviderInputSchema>; // ../contract/src/model-provider-rest.schemas.ts:39
type Response = z.infer<typeof apiResponseModelProvidersSchema>; // ../contract/src/model-provider-rest.schemas.ts:78
```

#### `GET /organization` · `getApiModelProvidersOrganization`

List the organization's own model providers with masked API keys. Requires organization:view at the organization.

Permission `organization:view`. Credential `api_key`. Declared at `src/transport/model-provider.rest.ts:108`.

Answers at `/api/model-providers/organization`, `/api/v1/model-providers/organization`; also, undocumented, `/api/model-providers/2026-08-07/organization`, `/api/v1/model-providers/2026-08-07/organization`, `/api/model-providers/latest/organization`, `/api/v1/model-providers/latest/organization`.

```typescript
type Response = z.infer<typeof apiResponseOrganizationModelProvidersSchema>; // ../contract/src/model-provider-rest.schemas.ts:145
```

#### `PUT /organization/:provider` · `putApiModelProvidersOrganizationByProvider`

Create or update an organization-level model provider. Secret fields left out, or sent masked, keep their stored value. Requires organization:manage at the organization.

Permission `organization:manage`. Credential `api_key`. Declared at `src/transport/model-provider.rest.ts:129`.

Answers at `/api/model-providers/organization/:provider`, `/api/v1/model-providers/organization/:provider`; also, undocumented, `/api/model-providers/2026-08-07/organization/:provider`, `/api/v1/model-providers/2026-08-07/organization/:provider`, `/api/model-providers/latest/organization/:provider`, `/api/v1/model-providers/latest/organization/:provider`.

```typescript
type Params = z.infer<typeof modelProviderRestParamsSchema>; // ../contract/src/model-provider-rest.schemas.ts:22
type Body = z.infer<typeof updateOrganizationModelProviderInputSchema>; // ../contract/src/model-provider-rest.schemas.ts:95
type Response = z.infer<typeof apiResponseOrganizationModelProviderSchema>; // ../contract/src/model-provider-rest.schemas.ts:132
```

#### `POST /organization/:provider` · `postApiModelProvidersOrganizationByProvider`

Add a model provider to the organization, next to any it already holds of the same provider. Never changes an existing one. `scopes` lists everywhere it applies, any mix of the organization, its teams and its projects; left out, it applies to the whole organization. Requires organization:manage at the organization, and write access at every scope named.

Permission `organization:manage`. Credential `api_key`. Declared at `src/transport/model-provider.rest.ts:169`.

Answers at `/api/model-providers/organization/:provider`, `/api/v1/model-providers/organization/:provider`; also, undocumented, `/api/model-providers/2026-08-07/organization/:provider`, `/api/v1/model-providers/2026-08-07/organization/:provider`, `/api/model-providers/latest/organization/:provider`, `/api/v1/model-providers/latest/organization/:provider`.

```typescript
type Params = z.infer<typeof modelProviderRestParamsSchema>; // ../contract/src/model-provider-rest.schemas.ts:22
type Body = z.infer<typeof createOrganizationModelProviderInputSchema>; // ../contract/src/model-provider-rest.schemas.ts:119
type Response = z.infer<typeof apiResponseOrganizationModelProviderSchema>; // ../contract/src/model-provider-rest.schemas.ts:132
```

### `playgroundRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/playground.rest.ts:12`  |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | browser                                |

#### `POST /api/playground` · `runPlaygroundCompletion`

Permission `playground:view`. Declared at `src/transport/playground.rest.ts:18`.

Answers at `/api/playground`, `/api/v1/playground`.

```typescript
// Body: playgroundRestBodySchema, ../contract/src/model-provider-rest.schemas.ts:257
interface Body {
  messages: unknown[];
}
type Headers = z.infer<typeof playgroundRestHeadersSchema>; // ../contract/src/model-provider-rest.schemas.ts:269
// Response: inline, src/transport/playground.rest.ts:29
type Response = unknown;
```

## tRPC transport

### `llmModelCost`

Contract `../contract/src/llm-model-cost.trpc.ts:19`, router `src/transport/llm-model-cost.trpc.ts:25`.

| Procedure                           | Kind     | Gate                                                                                                                                                                                                   | Input                                 | Output                               |
| ----------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------ |
| `llmModelCost.getAllForProject`     | query    | Permission `project:view`                                                                                                                                                                              | `modelCostProjectTrpcInputSchema`     | inline                               |
| `llmModelCost.createOrUpdate`       | mutation | Service-authorized: COST_WRITE_PERMISSIONS; manage is asked on the written scope (default this project), known only after parsing; that scope resolves to the one organization the cost is anchored to | `modelCostWriteTrpcInputSchema`       | `modelCostSchema`                    |
| `llmModelCost.delete`               | mutation | Service-authorized: COST_WRITE_PERMISSIONS; the scope is the stored row's, never the caller's projectId; manage is asked on it                                                                         | `modelCostDeleteTrpcInputSchema`      | –                                    |
| `llmModelCost.getModelLimits`       | query    | Permission `project:view`                                                                                                                                                                              | `modelCostModelLimitsTrpcInputSchema` | inline                               |
| `llmModelCost.previewMatchingSpans` | query    | Permission `traces:view`                                                                                                                                                                               | `modelCostPreviewTrpcInputSchema`     | `costRuleMatchingSpansPreviewSchema` |

```typescript
// llmModelCost.getAllForProject
// Input: modelCostProjectTrpcInputSchema, ../contract/src/model-cost.trpc-schemas.ts:27
interface Input {
  projectId: string;
}
// Output: z.array(modelCostListRowSchema) (inline, ../contract/src/llm-model-cost.trpc.ts:22)

// llmModelCost.createOrUpdate
type Input = z.infer<typeof modelCostWriteTrpcInputSchema>; // ../contract/src/model-cost.trpc-schemas.ts:128
type Output = z.infer<typeof modelCostSchema>; // ../contract/src/model-provider.ts:733

// llmModelCost.delete
// Input: modelCostDeleteTrpcInputSchema, ../contract/src/model-cost.trpc-schemas.ts:37
interface Input {
  projectId: string;
  id: string;
}

// llmModelCost.getModelLimits
// Input: modelCostModelLimitsTrpcInputSchema, ../contract/src/model-cost.trpc-schemas.ts:47
interface Input {
  projectId: string;
  model: string;
}
// Output: inline, ../contract/src/llm-model-cost.trpc.ts:34
type Output = {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxTokens?: number;
} | null;

// llmModelCost.previewMatchingSpans
// Input: modelCostPreviewTrpcInputSchema, ../contract/src/model-cost.trpc-schemas.ts:137
interface Input {
  projectId: string;
  model?: string;
  regex: string;
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  cacheReadCostPerToken?: number;
  cacheCreationCostPerToken?: number;
  cacheCreation1hCostPerToken?: number;
}
type Output = z.infer<typeof costRuleMatchingSpansPreviewSchema>; // ../contract/src/model-cost-preview.ts:68
```

### `modelProvider`

Contract `../contract/src/model-provider.trpc.ts:47`, router `src/transport/model-provider.trpc.ts:46`.

| Procedure                                         | Kind     | Gate                                                                                                                                                                                                                                                                   | Input                                                  | Output                                    |
| ------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------- |
| `modelProvider.getAllForProject`                  | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | `modelProviderListEntryMapTrpcSchema`     |
| `modelProvider.getAllForProjectForFrontend`       | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | `modelProviderListEntryMapTrpcSchema`     |
| `modelProvider.listAllForProjectForFrontend`      | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | inline                                    |
| `modelProvider.listDecisionModelsForProject`      | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | inline                                    |
| `modelProvider.listDecisionModelsForScopes`       | query    | Permission `project:view`                                                                                                                                                                                                                                              | `decisionModelsForScopesTrpcInputSchema`               | inline                                    |
| `modelProvider.listAllForOrganizationForFrontend` | query    | Permission `organization:view`                                                                                                                                                                                                                                         | `modelProviderOrganizationTrpcInputSchema`             | inline                                    |
| `modelProvider.update`                            | mutation | Service-authorized: PROVIDER_WRITE_PERMISSIONS; the tenant anchor is data: a project when one is named, otherwise the organization the provider belongs to, and the application's per-scope assertCanWrite is what checks it                                           | `modelProviderUpdateTrpcInputSchema`                   | `modelProviderSavedEntrySchema`           |
| `modelProvider.delete`                            | mutation | Service-authorized: PROVIDER_WRITE_PERMISSIONS; the tenant anchor is data: a project when one is named, otherwise the organization the provider belongs to, and the application's per-scope assertCanWrite is what checks it                                           | `modelProviderDeleteTrpcInputSchema`                   | –                                         |
| `modelProvider.validateApiKey`                    | mutation | Service-authorized: project:update, organization:manage; the credential probe leaves this process for the vendor with caller-supplied keys, so the application checks the caller may write the tenant they named BEFORE probing; that check is the whole authorization | `modelProviderValidateApiKeyTrpcInputSchema`           | `modelProviderCredentialVerdictSchema`    |
| `modelProvider.testConnection`                    | mutation | Service-authorized: PROVIDER_WRITE_PERMISSIONS; the tenant anchor is data: a project when one is named, otherwise the organization the provider belongs to, and the application's per-scope assertCanWrite is what checks it                                           | `modelProviderTestConnectionTrpcInputSchema`           | `modelProviderCredentialVerdictSchema`    |
| `modelProvider.codexSignInStart`                  | mutation | Permission `project:update`                                                                                                                                                                                                                                            | `modelProviderProjectTrpcInputSchema`                  | `modelProviderCodexSignInStartSchema`     |
| `modelProvider.codexSignInPoll`                   | mutation | Permission `project:update`                                                                                                                                                                                                                                            | `modelProviderCodexSignInPollTrpcInputSchema`          | `modelProviderCodexSignInPollSchema`      |
| `modelProvider.codexApplyCodingDefaults`          | mutation | Permission `project:update`                                                                                                                                                                                                                                            | `modelProviderCodexApplyCodingDefaultsTrpcInputSchema` | `modelProviderCodexDefaultsAppliedSchema` |
| `modelProvider.codexStatus`                       | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | `modelProviderCodexStatusSchema`          |
| `modelProvider.isManagedProvider`                 | query    | Permission `organization:view`                                                                                                                                                                                                                                         | `modelProviderIsManagedTrpcInputSchema`                | `modelProviderIsManagedSchema`            |
| `modelProvider.validateKeyWithCustomUrl`          | query    | Permission `project:update`                                                                                                                                                                                                                                            | `modelProviderValidateKeyWithCustomUrlTrpcInputSchema` | `modelProviderCredentialVerdictSchema`    |
| `modelProvider.getResolvedDefault`                | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelDefaultResolvedTrpcInputSchema`                  | inline                                    |
| `modelProvider.getDefaultModelsForProject`        | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelProviderProjectTrpcInputSchema`                  | `modelDefaultSnapshotSchema`              |
| `modelProvider.setRoleAssignmentForScope`         | mutation | Service-authorized: DEFAULT_WRITE_PERMISSIONS; the tier is data: the scope the caller names decides the permission, and the application's assertCanWriteDefault is what checks it                                                                                      | `modelDefaultRoleAssignmentTrpcInputSchema`            | `modelProviderOkAckSchema`                |
| `modelProvider.setFeatureOverrideForScope`        | mutation | Service-authorized: DEFAULT_WRITE_PERMISSIONS; the tier is data: the scope the caller names decides the permission, and the application's assertCanWriteDefault is what checks it                                                                                      | `modelDefaultFeatureOverrideTrpcInputSchema`           | `modelProviderOkAckSchema`                |
| `modelProvider.saveDefaultModelsConfig`           | mutation | Service-authorized: DEFAULT_WRITE_PERMISSIONS; the tier is data: the scope the caller names decides the permission, and the application's assertCanWriteDefault is what checks it                                                                                      | `modelDefaultConfigSaveTrpcInputSchema`                | `modelDefaultConfigSavedSchema`           |
| `modelProvider.deleteDefaultModelsConfig`         | mutation | Service-authorized: DEFAULT_WRITE_PERMISSIONS; the scopes are the stored row's, not the caller's input, so only the application can know which permissions to require                                                                                                  | `modelDefaultConfigDeleteTrpcInputSchema`              | `modelProviderOkAckSchema`                |
| `modelProvider.getInheritedValuesForScopes`       | query    | Permission `project:view`                                                                                                                                                                                                                                              | `modelDefaultInheritedValuesTrpcInputSchema`           | `modelDefaultInheritedValuesSchema`       |

```typescript
// modelProvider.getAllForProject
// Input: modelProviderProjectTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:68
interface Input {
  projectId: string;
}
type Output = z.infer<typeof modelProviderListEntryMapTrpcSchema>; // ../contract/src/model-provider.trpc-schemas.ts:346

// modelProvider.getAllForProjectForFrontend
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
type Output = z.infer<typeof modelProviderListEntryMapTrpcSchema>; // ../contract/src/model-provider.trpc-schemas.ts:346

// modelProvider.listAllForProjectForFrontend
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
// Output: z.array(modelProviderListEntrySchema) (inline, ../contract/src/model-provider.trpc.ts:61)

// modelProvider.listDecisionModelsForProject
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
// Output: inline, ../contract/src/model-provider.trpc.ts:70
type Output = {
  value: string;
  label: string;
  onlyIfPicked?: true;
}[];

// modelProvider.listDecisionModelsForScopes
// Input: decisionModelsForScopesTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:323
interface Input {
  projectId: string;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
// Output: inline, ../contract/src/model-provider.trpc.ts:85
type Output = {
  value: string;
  label: string;
}[];

// modelProvider.listAllForOrganizationForFrontend
// Input: modelProviderOrganizationTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:78
interface Input {
  organizationId: string;
}
// Output: z.array(modelProviderListEntrySchema) (inline, ../contract/src/model-provider.trpc.ts:90)

// modelProvider.update
type Input = z.infer<typeof modelProviderUpdateTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:141
type Output = z.infer<typeof modelProviderSavedEntrySchema>; // ../contract/src/model-provider-list-entry.ts:74

// modelProvider.delete
// Input: modelProviderDeleteTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:154
interface Input {
  id?: string;
  projectId?: string;
  organizationId?: string;
  provider: string;
}

// modelProvider.validateApiKey
// Input: modelProviderValidateApiKeyTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:173
interface Input {
  projectId?: string;
  organizationId?: string;
  provider: string;
  customKeys: Record<string, string>;
  model?: string;
  scopes?: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
type Output = z.infer<typeof modelProviderCredentialVerdictSchema>; // ../contract/src/model-provider.ts:387

// modelProvider.testConnection
// Input: modelProviderTestConnectionTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:186
interface Input {
  projectId?: string;
  organizationId?: string;
  actorId?: string;
  modelProviderId: string;
}
type Output = z.infer<typeof modelProviderCredentialVerdictSchema>; // ../contract/src/model-provider.ts:387

// modelProvider.codexSignInStart
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
// Output: modelProviderCodexSignInStartSchema, ../contract/src/model-provider.trpc-schemas.ts:361
interface Output {
  userCode: string;
  deviceAuthId: string;
  verificationUrl: string;
  intervalSeconds: number;
}

// modelProvider.codexSignInPoll
// Input: modelProviderCodexSignInPollTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:203
interface Input {
  projectId: string;
  deviceAuthId: string;
  userCode: string;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  setAsCodingDefaults?: boolean;
  modelProviderId?: string;
}
// Output: modelProviderCodexSignInPollSchema, ../contract/src/model-provider.trpc-schemas.ts:382
type Output =
  | {
      status: "pending";
    }
  | {
      status: "complete";
      providerId?: string;
      email: string;
      plan: string;
    };

// modelProvider.codexApplyCodingDefaults
// Input: modelProviderCodexApplyCodingDefaultsTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:213
interface Input {
  projectId: string;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
// Output: modelProviderCodexDefaultsAppliedSchema, ../contract/src/model-provider.trpc-schemas.ts:400
interface Output {
  applied: true;
}

// modelProvider.codexStatus
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
// Output: modelProviderCodexStatusSchema, ../contract/src/model-provider.ts:416
type Output =
  | {
      connected: false;
    }
  | {
      connected: true;
      providerId: string;
      plan: string;
    };

// modelProvider.isManagedProvider
// Input: modelProviderIsManagedTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:223
interface Input {
  organizationId: string;
  provider: string;
}
// Output: modelProviderIsManagedSchema, ../contract/src/model-provider.trpc-schemas.ts:408
interface Output {
  managed: boolean;
}

// modelProvider.validateKeyWithCustomUrl
// Input: modelProviderValidateKeyWithCustomUrlTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:234
interface Input {
  projectId: string;
  provider: string;
  customBaseUrl?: string;
}
type Output = z.infer<typeof modelProviderCredentialVerdictSchema>; // ../contract/src/model-provider.ts:387

// modelProvider.getResolvedDefault
// Input: modelDefaultResolvedTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:259
interface Input {
  projectId: string;
  featureKey: string;
}
// Output: inline, ../contract/src/model-provider.trpc.ts:142
type Output = {
  model: string;
  source: "feature_override" | "role_default" | "inferred";
  scope: "project" | "team" | "organization" | null;
  inferredFromProvider?: string;
} | null;

// modelProvider.getDefaultModelsForProject
type Input = z.infer<typeof modelProviderProjectTrpcInputSchema>; // ../contract/src/model-provider.trpc-schemas.ts:68
type Output = z.infer<typeof modelDefaultSnapshotSchema>; // ../contract/src/model-provider.ts:582

// modelProvider.setRoleAssignmentForScope
// Input: modelDefaultRoleAssignmentTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:271
interface Input {
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
  role: "DEFAULT" | "FAST" | "LANGY" | "EMBEDDINGS" | "INSTANT_EVALS" | "JUDGE";
  model: string | null;
}
// Output: modelProviderOkAckSchema, ../contract/src/model-provider.trpc-schemas.ts:390
interface Output {
  ok: true;
}

// modelProvider.setFeatureOverrideForScope
// Input: modelDefaultFeatureOverrideTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:283
interface Input {
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
  featureKey: string;
  model: string | null;
}
type Output = z.infer<typeof modelProviderOkAckSchema>; // ../contract/src/model-provider.trpc-schemas.ts:390

// modelProvider.saveDefaultModelsConfig
// Input: modelDefaultConfigSaveTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:294
interface Input {
  id?: string;
  config: Record<string, string>;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
// Output: modelDefaultConfigSavedSchema, ../contract/src/model-provider.trpc-schemas.ts:416
interface Output {
  id: string;
}

// modelProvider.deleteDefaultModelsConfig
// Input: modelDefaultConfigDeleteTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:301
interface Input {
  id: string;
}
type Output = z.infer<typeof modelProviderOkAckSchema>; // ../contract/src/model-provider.trpc-schemas.ts:390

// modelProvider.getInheritedValuesForScopes
// Input: modelDefaultInheritedValuesTrpcInputSchema, ../contract/src/model-provider.trpc-schemas.ts:312
interface Input {
  projectId: string;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  excludeConfigId?: string;
}
type Output = z.infer<typeof modelDefaultInheritedValuesSchema>; // ../contract/src/model-provider.ts:711
```

### `privateModelEndpoint`

Contract `../contract/src/private-model-endpoint.trpc.ts:21`, router `src/transport/private-model-endpoint.trpc.ts:15`.

| Procedure                                  | Kind     | Gate                             | Input                                         | Output                              |
| ------------------------------------------ | -------- | -------------------------------- | --------------------------------------------- | ----------------------------------- |
| `privateModelEndpoint.listForOrganization` | query    | Permission `organization:manage` | `privateModelEndpointOrganizationInputSchema` | inline                              |
| `privateModelEndpoint.bind`                | mutation | Permission `organization:manage` | `privateModelEndpointBindInputSchema`         | `privateModelEndpointBindingSchema` |
| `privateModelEndpoint.rebind`              | mutation | Permission `organization:manage` | `privateModelEndpointRebindInputSchema`       | `privateModelEndpointBindingSchema` |
| `privateModelEndpoint.unbind`              | mutation | Permission `organization:manage` | `privateModelEndpointUnbindInputSchema`       | inline                              |
| `privateModelEndpoint.listForStaff`        | query    | Platform permission `ops:view`   | `privateModelEndpointOrganizationInputSchema` | inline                              |
| `privateModelEndpoint.register`            | mutation | Platform permission `ops:manage` | `privateModelEndpointRegisterInputSchema`     | `staffPrivateModelEndpointSchema`   |
| `privateModelEndpoint.update`              | mutation | Platform permission `ops:manage` | `privateModelEndpointUpdateInputSchema`       | `staffPrivateModelEndpointSchema`   |
| `privateModelEndpoint.remove`              | mutation | Platform permission `ops:manage` | `privateModelEndpointRemoveInputSchema`       | inline                              |

```typescript
// privateModelEndpoint.listForOrganization
// Input: privateModelEndpointOrganizationInputSchema, ../contract/src/private-model-endpoint.ts:356
interface Input {
  organizationId: string;
}
// Output: inline, ../contract/src/private-model-endpoint.trpc.ts:25
type Output = {
  id: string;
  name: string;
  region: string;
  status: "in_use" | "unbound";
  bindings: {
    id: string;
    endpointId: string;
    hostname: string;
  }[];
}[];

// privateModelEndpoint.bind
// Input: privateModelEndpointBindInputSchema, ../contract/src/private-model-endpoint.ts:318
interface Input {
  organizationId: string;
  endpointId: string;
  hostname: string;
}
// Output: privateModelEndpointBindingSchema, ../contract/src/private-model-endpoint.ts:266
interface Output {
  id: string;
  endpointId: string;
  hostname: string;
}

// privateModelEndpoint.rebind
// Input: privateModelEndpointRebindInputSchema, ../contract/src/private-model-endpoint.ts:334
interface Input {
  organizationId: string;
  bindingId: string;
  endpointId: string;
  hostname: string;
}
type Output = z.infer<typeof privateModelEndpointBindingSchema>; // ../contract/src/private-model-endpoint.ts:266

// privateModelEndpoint.unbind
// Input: privateModelEndpointUnbindInputSchema, ../contract/src/private-model-endpoint.ts:345
interface Input {
  organizationId: string;
  bindingId: string;
}
// Output: inline, ../contract/src/private-model-endpoint.trpc.ts:37
interface Output {
  id: string;
}

// privateModelEndpoint.listForStaff
type Input = z.infer<typeof privateModelEndpointOrganizationInputSchema>; // ../contract/src/private-model-endpoint.ts:356
// Output: z.array(staffPrivateModelEndpointSchema) (inline, ../contract/src/private-model-endpoint.trpc.ts:42)

// privateModelEndpoint.register
// Input: privateModelEndpointRegisterInputSchema, ../contract/src/private-model-endpoint.ts:371
interface Input {
  organizationId: string;
  name: string;
  region: string;
  addresses: string[];
  port?: number;
}
type Output = z.infer<typeof staffPrivateModelEndpointSchema>; // ../contract/src/private-model-endpoint.ts:304

// privateModelEndpoint.update
// Input: privateModelEndpointUpdateInputSchema, ../contract/src/private-model-endpoint.ts:391
interface Input {
  organizationId: string;
  endpointId: string;
  name: string;
  region: string;
  addresses: string[];
  port: number;
}
type Output = z.infer<typeof staffPrivateModelEndpointSchema>; // ../contract/src/private-model-endpoint.ts:304

// privateModelEndpoint.remove
// Input: privateModelEndpointRemoveInputSchema, ../contract/src/private-model-endpoint.ts:402
interface Input {
  organizationId: string;
  endpointId: string;
}
// Output: inline, ../contract/src/private-model-endpoint.trpc.ts:55
interface Output {
  id: string;
}
```

### `translate`

Contract `../contract/src/translate.trpc.ts:32`, router `src/transport/translate.trpc.ts:10`.

| Procedure             | Kind     | Gate                     | Input                      | Output                      |
| --------------------- | -------- | ------------------------ | -------------------------- | --------------------------- |
| `translate.translate` | mutation | Permission `traces:view` | `translateTextInputSchema` | `translateTextOutputSchema` |

```typescript
// translate.translate
// Input: translateTextInputSchema, ../contract/src/translate.trpc.ts:23
interface Input {
  projectId: string;
  textToTranslate: string;
}
// Output: translateTextOutputSchema, ../contract/src/translate.trpc.ts:30
interface Output {
  translation: string;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `model_provider_platform_spend` (aggregate `model_provider_platform_usage`)

Declared at `src/eventing/model-provider-platform-spend.pipeline.ts:51`. Events: `platformUsageWriteRequestedEventSchema`.

| Kind            | Name                         | Handles                               | Declared at                                                 |
| --------------- | ---------------------------- | ------------------------------------- | ----------------------------------------------------------- |
| command         | `requestPlatformUsageWrite`  | –                                     | `src/eventing/model-provider-platform-spend.pipeline.ts:56` |
| process manager | `modelProviderPlatformSpend` | intents `writePlatformUsage` (outbox) | `src/eventing/model-provider-platform-spend.pipeline.ts:57` |

### Tasks

Run by the tasks process, before serve.

| Task                                   | Class                                  | Declared at                                                 |
| -------------------------------------- | -------------------------------------- | ----------------------------------------------------------- |
| `model-registry-sync`                  | `ModelRegistrySyncTask`                | `src/tasks/model-registry-sync.task.ts:579`                 |
| `model-provider-migrate-custom-models` | `ModelProviderCustomModelsMigrateTask` | `src/tasks/model-provider-custom-models-migrate.task.ts:62` |

## Configuration

| Kind   | Leaf                                         | Environment variable                           | Declared at                                   |
| ------ | -------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| secret | `...ModelProviderModule.platformCredentials` | ≈ `...ModelProviderModule.platformCredentials` | `src/app/model-provider.app.ts:339`           |
| secret | `...ModelProviderModule.operationalSecrets`  | ≈ `...ModelProviderModule.operationalSecrets`  | `src/app/model-provider.app.ts:340`           |
| config | `blockLocalHttpCalls`                        | `BLOCK_LOCAL_HTTP_CALLS`                       | `../contract/src/model-provider.config.ts:32` |
| config | `allowedProxyHosts`                          | `ALLOWED_PROXY_HOSTS`                          | `../contract/src/model-provider.config.ts:33` |
| config | `defaultModel`                               | `LANGWATCH_DEFAULT_MODEL`                      | `../contract/src/model-provider.config.ts:34` |
| config | `nlpServiceUrl`                              | `LANGWATCH_NLP_SERVICE`                        | `../contract/src/model-provider.config.ts:35` |
| config | `gatewayInternalUrl`                         | `LW_GATEWAY_INTERNAL_URL`                      | `../contract/src/model-provider.config.ts:36` |
| config | `gatewayPublicUrl`                           | `LW_GATEWAY_PUBLIC_URL`                        | `../contract/src/model-provider.config.ts:37` |
| config | `gatewayLegacyUrl`                           | `LW_GATEWAY_BASE_URL`                          | `../contract/src/model-provider.config.ts:38` |
| config | `probeBaseUrls.gemini`                       | `GEMINI_BASE_URL`                              | `../contract/src/model-provider.config.ts:44` |
| config | `probeBaseUrls.deepseek`                     | `DEEPSEEK_BASE_URL`                            | `../contract/src/model-provider.config.ts:45` |
| config | `probeBaseUrls.xai`                          | `XAI_BASE_URL`                                 | `../contract/src/model-provider.config.ts:46` |
| config | `probeBaseUrls.cerebras`                     | `CEREBRAS_BASE_URL`                            | `../contract/src/model-provider.config.ts:47` |
| config | `probeBaseUrls.groq`                         | `GROQ_BASE_URL`                                | `../contract/src/model-provider.config.ts:48` |
| config | `probeBaseUrls.elevenlabs`                   | `ELEVENLABS_BASE_URL`                          | `../contract/src/model-provider.config.ts:49` |
| config | `providerFallbacks.OPENAI_BASE_URL`          | `OPENAI_BASE_URL`                              | `../contract/src/model-provider.config.ts:56` |
| config | `providerFallbacks.ANTHROPIC_BASE_URL`       | `ANTHROPIC_BASE_URL`                           | `../contract/src/model-provider.config.ts:57` |
| config | `providerFallbacks.AZURE_OPENAI_ENDPOINT`    | `AZURE_OPENAI_ENDPOINT`                        | `../contract/src/model-provider.config.ts:58` |
| config | `providerFallbacks.CUSTOM_BASE_URL`          | `CUSTOM_BASE_URL`                              | `../contract/src/model-provider.config.ts:59` |
| config | `providerFallbacks.VERTEXAI_PROJECT`         | `VERTEXAI_PROJECT`                             | `../contract/src/model-provider.config.ts:60` |
| config | `providerFallbacks.VERTEXAI_LOCATION`        | `VERTEXAI_LOCATION`                            | `../contract/src/model-provider.config.ts:61` |
| config | `providerFallbacks.AWS_REGION_NAME`          | `AWS_REGION_NAME`                              | `../contract/src/model-provider.config.ts:62` |
| config | `allowAmbientBedrockCredentials`             | `BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS`     | `../contract/src/model-provider.config.ts:68` |
| config | `modelDataResidency`                         | `MODEL_DATA_RESIDENCY`                         | `../contract/src/model-provider.config.ts:73` |
| config | `codexOAuthIssuer`                           | `CODEX_OAUTH_ISSUER`                           | `../contract/src/model-provider.config.ts:75` |

<!-- readme:generated:end -->
