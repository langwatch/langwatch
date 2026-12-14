# @langwatch/data-privacy-process

The server half of [data-privacy](../README.md). Data privacy: per-scope rules and the PII redaction level a project runs at.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("data-privacy").withRepositories(dataPrivacyRepositories).withChannels(dataPrivacyChannels).withApi(DataPrivacyModule).withTransports(dataPrivacyTrpcTransport).withEventing(piiRedactionSpendEventing)`, `src/data-privacy.module.ts:14`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`DataPrivacyApi`)

Callable data-privacy operations shared by process peers after composition.

Peers call these through the token, declared at `../contract/src/data-privacy.api.ts:71`; nothing else in this package is public.

#### `getResolvedForProject`

```typescript
getResolvedForProject(input: { projectId: string }): Promise<ResolvedDataPrivacy>;
```

#### `getResolvedForProjects`

The strictest fold of every listed project's policy, for a read that sees several (ADR-177 decision 9). The memo holds one request's folds.

```typescript
getResolvedForProjects(input: { projectIds: readonly string[]; memo?: PrivacyPolicyRequestMemo; }): Promise<ResolvedDataPrivacy>;
```

#### `intoGoogleApplicationCredentials`

Hands the deployment's Google service-account credential, which this module owns, to `build` — undefined where none is configured — and answers what `build` made of it: the value never leaves the closure.

```typescript
intoGoogleApplicationCredentials(build: (credential: string | undefined) => Out): Out;
```

#### `listOrganizationRules`

```typescript
listOrganizationRules(input: { organizationId: string }): Promise<DataPrivacyPolicy[]>;
```

#### `setForScope`

The system write, anchored to an organization the caller already resolved. The settings door does not use it: it goes through `setScopeRule`, which authorizes the target scope first.

```typescript
setForScope(input: { organizationId: string; scope: DataPrivacyScope; personalOnly: boolean; config: DataPrivacyConfig; }): Promise<DataPrivacyPolicy>;
```

#### `removeForScope`

```typescript
removeForScope(input: { organizationId: string; scope: DataPrivacyScope; personalOnly: boolean; }): Promise<void>;
```

#### `getPiiRedactionLevel`

The level this project's PII is redacted at; a custom entity list reads as STRICT.

```typescript
getPiiRedactionLevel(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel>;
```

#### `setPiiRedactionLevel`

Writes the level into the project's own rule, keeping every other field it sets.

```typescript
setPiiRedactionLevel(input: { projectId: string; level: DataPrivacyPiiRedactionLevel; }): Promise<void>;
```

#### `getPiiModelScope`

The project's resolved model scope, for a staff session of its organization (ADR-202).

```typescript
getPiiModelScope(input: { organizationId: string; projectId: string }): Promise<PiiModelScope>;
```

#### `setPiiModelScope`

Sets the model fields and skipped categories on one existing Strict or Custom rule above the project, keeping every other field, and answers the project's scope after (ADR-202).

```typescript
setPiiModelScope(input: PiiModelScopeWrite): Promise<PiiModelScope>;
```

#### `getSnapshot`

The privacy settings surface. Each operation authorizes the caller against the scope it acts on after anchoring that scope to the acting project's organization, never against the project id the input also carries.

```typescript
getSnapshot(input: { projectId: string } & DataPrivacyCallerInput): Promise<DataPrivacySnapshot>;
```

#### `setScopeRule`

```typescript
setScopeRule(input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput): Promise<DataPrivacyPolicy>;
```

#### `removeScopeRule`

```typescript
removeScopeRule(input: DataPrivacyScopeTarget & DataPrivacyCallerInput): Promise<void>;
```

#### `acceptPiiRedactionModel`

Records an organization admin's acceptance of the PII Redaction Model's price, which a priced Cloud organization needs before Strict runs on the model (ADR-201 decision 15). The door authorizes the organization; a second acceptance keeps the first.

```typescript
acceptPiiRedactionModel(input: { organizationId: string } & DataPrivacyCallerInput): Promise<void>;
```

#### `detectPii`

A public PII call on PII Redaction 1: refused with `pii_price_not_accepted` until an admin accepted the price, and with `pii_credits_required` (402) when nobody pays (ADR-250); then priced per character once per `requestKey`.

```typescript
detectPii(input: PiiCallInput): Promise<PiiDetection>;
```

#### `redactPii`

As `detectPii`, answering the text with each entity replaced by its type marker.

```typescript
redactPii(input: PiiCallInput): Promise<PiiRedaction>;
```

#### `dropsAnyContent`

True when this project's resolved policy drops any span content at all — the interlock the ingest edge checks before externalizing inline media, so bytes are never stored for content the policy will discard.

```typescript
dropsAnyContent(input: { projectId: string }): Promise<boolean>;
```

#### `countPiiRedactionOutcomes`

Every organization's tallied PII redaction model outcomes per UTC day over the range.

```typescript
countPiiRedactionOutcomes(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionOutcomeCount[]>;
```

#### `findPiiRedactionUsage`

Every organization's tallied PII redaction model usage per UTC day, use and outcome over the range, with characters, calls and held repeats. Tallied from release 2026-12-09 on.

```typescript
findPiiRedactionUsage(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionUsageCount[]>;
```

#### `redactLog`

```typescript
redactLog(input: DataPrivacyLogRecord, piiRedactionLevel: DataPrivacyPiiRedactionLevel, tenantId?: string): Promise<void>;
```

#### `redactMetricAttributes`

```typescript
redactMetricAttributes(input: DataPrivacyMetricAttributes, piiRedactionLevel: DataPrivacyPiiRedactionLevel, tenantId?: string): Promise<void>;
```

#### `redactSpan`

Redacts the span and its resource in place, at the level the ingest resolved.

```typescript
redactSpan(input: { span: OtlpSpan; resource: OtlpResource | null; piiRedactionLevel: DataPrivacyPiiRedactionLevel; tenantId: string; }): Promise<void>;
```

#### `evaluatePiiOnModel`

Checks one evaluator or guardrail text on the PII model (ADR-213), billed on a paid plan. `failed` when the model gave no answer; throws `PiiModelPlanRequiredError` without a plan.

```typescript
evaluatePiiOnModel(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel>;
```

#### `getPiiEvaluationAccess`

Whether the project's organization can run the PII evaluator, for the picker (ADR-213).

```typescript
getPiiEvaluationAccess(input: { projectId: string }): Promise<PiiEvaluationAccess>;
```

#### `dropSpanContent`

Strips the content the project's policy never stores; fail-open, never throws.

```typescript
dropSpanContent(input: { span: OtlpSpan; projectId: string }): Promise<SpanContentDropResult>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `dataPrivacy`

Contract `../contract/src/data-privacy.trpc.ts:55`, router `src/transport/data-privacy.trpc.ts:36`.

| Procedure                             | Kind     | Gate                                                                                                                                                                                                                                                          | Input                                | Output                      |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------- |
| `dataPrivacy.getSnapshot`             | query    | Permission `project:view`                                                                                                                                                                                                                                     | `dataPrivacyProjectScopeSchema`      | `dataPrivacySnapshotSchema` |
| `dataPrivacy.setForScope`             | mutation | Service-authorized: SCOPE_TARGETED_PERMISSIONS; The authorized target is the organization, department, team or project named by `scope`, which the app anchors to this project's organization first — the `projectId` this input also carries is not acted on | inline                               | `dataPrivacyPolicySchema`   |
| `dataPrivacy.removeForScope`          | mutation | Service-authorized: SCOPE_TARGETED_PERMISSIONS; The authorized target is the organization, department, team or project named by `scope`, which the app anchors to this project's organization first — the `projectId` this input also carries is not acted on | `dataPrivacyScopeTargetInputSchema`  | –                           |
| `dataPrivacy.acceptPiiRedactionModel` | mutation | Permission `organization:manage`                                                                                                                                                                                                                              | `dataPrivacyOrganizationInputSchema` | –                           |

```typescript
// dataPrivacy.getSnapshot
// Input: dataPrivacyProjectScopeSchema, ../contract/src/data-privacy.trpc.ts:23
interface Input {
  projectId: string;
}
type Output = z.infer<typeof dataPrivacySnapshotSchema>; // ../contract/src/data-privacy.snapshot.ts:113

// dataPrivacy.setForScope
// Input: z.object({ ...dataPrivacyScopeTargetInputSchema.shape, config: dataPrivacyConfigSchema }) (inline, ../contract/src/data-privacy.trpc.ts:72)
type Output = z.infer<typeof dataPrivacyPolicySchema>; // ../contract/src/data-privacy.ts:262

// dataPrivacy.removeForScope
// Input: dataPrivacyScopeTargetInputSchema, ../contract/src/data-privacy.trpc.ts:53
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "DEPARTMENT" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  personalOnly: boolean;
}

// dataPrivacy.acceptPiiRedactionModel
// Input: dataPrivacyOrganizationInputSchema, ../contract/src/data-privacy.trpc.ts:31
interface Input {
  organizationId: string;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `data_privacy_pii_redaction_spend` (aggregate `pii_redaction_spend`)

Declared at `src/eventing/pii-redaction-spend.pipeline.ts:35`. Events: `piiRedactionSpendPricedEventSchema`.

| Kind    | Name                | Handles | Declared at                                       |
| ------- | ------------------- | ------- | ------------------------------------------------- |
| command | `recordSpendPriced` | –       | `src/eventing/pii-redaction-spend.pipeline.ts:40` |

## Configuration

| Kind   | Leaf                           | Environment variable                 | Declared at                                 |
| ------ | ------------------------------ | ------------------------------------ | ------------------------------------------- |
| secret | `googleApplicationCredentials` | `GOOGLE_APPLICATION_CREDENTIALS`     | `src/app/data-privacy.app.ts:163`           |
| secret | `requestIdKey`                 | `API_KEY_PEPPER`                     | `src/app/data-privacy.app.ts:165`           |
| secret | `requestIdKeyFallback`         | `CREDENTIALS_SECRET`                 | `src/app/data-privacy.app.ts:166`           |
| secret | `requestIdKeyLastFallback`     | `NEXTAUTH_SECRET`                    | `src/app/data-privacy.app.ts:167`           |
| config | `googleDlpDisabled`            | `LANGWATCH_DISABLE_GOOGLE_DLP`       | `../contract/src/data-privacy.config.ts:11` |
| config | `enforcement`                  | `LANGWATCH_DATA_PRIVACY_ENFORCEMENT` | `../contract/src/data-privacy.config.ts:16` |
| config | `nodeEnvironment`              | `NODE_ENV`                           | `../contract/src/data-privacy.config.ts:18` |
| config | `langevalsEndpoint`            | `LANGEVALS_ENDPOINT`                 | `../contract/src/data-privacy.config.ts:20` |
| config | `piiRedactionModelEndpoint`    | `PII_REDACTION_MODEL_ENDPOINT`       | `../contract/src/data-privacy.config.ts:25` |
| config | `isSaas`                       | `IS_SAAS`                            | `../contract/src/data-privacy.config.ts:27` |

<!-- readme:generated:end -->
