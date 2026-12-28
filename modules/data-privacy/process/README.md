# @langwatch/data-privacy-process

The server half of [data-privacy](../README.md). Data privacy: per-scope rules and the PII redaction level a project runs at.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("data-privacy").withRepositories(dataPrivacyRepositories).withChannels(dataPrivacyChannels).withApi(DataPrivacyModule).withTransports(dataPrivacyTrpcTransport, dataPrivacyRest).withEventing(piiRedactionSpendEventing).withEventing(dataPrivacyFactsEventing).withMigrations(…)`, `src/data-privacy.module.ts:18`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`DataPrivacyApi`)

Callable data-privacy operations shared by process peers after composition.

Peers call these through the token, declared at `../contract/src/data-privacy.api.ts:103`; nothing else in this package is public.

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

#### `assertPiiRedactionLevelSettable`

Throws as `setPiiRedactionLevel` would for a change LangWatch pays for, writing nothing, so a caller that saves more beside the level refuses the whole request first.

```typescript
assertPiiRedactionLevelSettable(input: { projectId: string; level: DataPrivacyPiiRedactionLevel; }): Promise<void>;
```

#### `getPiiModelScope`

The project's resolved model scope, for a staff session of its organization (ADR-202).

```typescript
getPiiModelScope(input: { organizationId: string; projectId: string }): Promise<PiiModelScope>;
```

#### `setPiiModelScope`

Sets the model fields, skipped categories and patterns on one existing Strict or Custom rule above the project, keeping every other field, and answers the project's scope after (ADR-202).

```typescript
setPiiModelScope(input: PiiModelScopeWrite): Promise<PiiModelScope>;
```

#### `findPiiReadAroundEstimates`

What reading around the project's patterns would have read and cost on each of the last `days` UTC days, counted while its rule is in count mode; for a staff session (ADR-202, ADR-278).

```typescript
findPiiReadAroundEstimates(input: { organizationId: string; projectId: string; days: number; }): Promise<PiiReadAroundEstimate[]>;
```

#### `setPiiModelKeptFree`

Staff only (ADR-202): keeps LangWatch paying the PII model for the organization whatever its admins change, up to the monthly cap, or stops that.

```typescript
setPiiModelKeptFree(input: PiiModelKeptFreeWrite): Promise<PiiModelKeptFree>;
```

#### `setPiiCheckTerms`

Staff only (ADR-202): keeps the organization's PII checks free up to an amount a month, charges them from now with no admin's yes, sets their maximum, or takes any of it away.

```typescript
setPiiCheckTerms(input: PiiCheckTermsWrite): Promise<PiiCheckTerms>;
```

#### `getSnapshot`

The privacy settings surface. Each operation authorizes the caller against the scope it acts on after anchoring that scope to the acting project's organization, never against the project id the input also carries.

```typescript
getSnapshot(input: { projectId: string } & DataPrivacyCallerInput): Promise<DataPrivacySnapshot>;
```

#### `setScopeRule`

```typescript
setScopeRule(input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput & DataPrivacyPaidPiiInput): Promise<DataPrivacyPolicy>;
```

#### `removeScopeRule`

```typescript
removeScopeRule(input: DataPrivacyScopeTarget & DataPrivacyCallerInput & DataPrivacyPaidPiiInput): Promise<void>;
```

#### `getOrganizationSnapshot`

The settings snapshot for the organization itself, with no project in scope.

```typescript
getOrganizationSnapshot(input: { organizationId: string } & DataPrivacyCallerInput): Promise<DataPrivacySnapshot>;
```

#### `setOrganizationScopeRule`

Writes the rule at a target of this organization; the door asked the target tier's permission. Only a person who manages the organization adds an API key (ADR-208).

```typescript
setOrganizationScopeRule(input: DataPrivacyOrganizationScopeTarget & { config: DataPrivacyConfig; } & DataPrivacyOptionalCallerInput & DataPrivacyPaidPiiInput): Promise<DataPrivacyPolicy>;
```

#### `removeOrganizationScopeRule`

Removes the rule at a target of this organization, refused as the write is.

```typescript
removeOrganizationScopeRule(input: DataPrivacyOrganizationScopeTarget & DataPrivacyOptionalCallerInput & DataPrivacyPaidPiiInput): Promise<void>;
```

#### `acceptPiiRedactionModel`

Records an organization admin's acceptance of the PII Redaction Model's price, which a priced Cloud organization needs before Strict runs on the model (ADR-201 decision 15). The door authorizes the organization; a second acceptance keeps the first.

```typescript
acceptPiiRedactionModel(input: { organizationId: string } & DataPrivacyCallerInput): Promise<void>;
```

#### `acceptPiiChecksPrice`

An admin's acceptance of the price for PII checks alone; traces are left as they were. A second acceptance keeps the first. An API key has no `userId` and is always refused.

```typescript
acceptPiiChecksPrice(input: { projectId: string; userId: string | null }): Promise<void>;
```

#### `getPiiCheckTerms`

The terms of the project's organization's PII checks. Throws when they cannot be read.

```typescript
getPiiCheckTerms(input: { projectId: string }): Promise<PiiCheckTerms>;
```

#### `isPiiCheckLeftOn`

Whether the project's PII checks may stay switched on: an admin accepted a price that covers them, or staff charge them or keep them free. False self-hosted. Throws when the terms cannot be read.

```typescript
isPiiCheckLeftOn(input: { projectId: string }): Promise<boolean>;
```

#### `detectPii`

A PII call on PII Redaction 1: `pii_price_not_accepted` until an admin accepts the price; `pii_credits_required` (402) when nobody pays and no free allowance is left (ADR-250, ADR 002), `pii_free_allowance_used` past it with credits off; else priced per character per `requestKey`.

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

#### `findOrganizationsDroppingContent`

Which of the named organizations hold a rule that drops content, at any scope (ADR-202).

```typescript
findOrganizationsDroppingContent(input: { organizationIds: readonly string[]; }): Promise<string[]>;
```

#### `findProjectContentDrops`

What each named project of one organization drops, with the rules behind it (ADR-202): a project that drops nothing is absent. Counts custom patterns and never answers one.

```typescript
findProjectContentDrops(input: { organizationId: string; projectIds: readonly string[]; }): Promise<ProjectContentDrop[]>;
```

#### `getDroppedFieldFilter`

The field names under which stored logs and metrics can hold the named categories.

```typescript
getDroppedFieldFilter(input: { categories: readonly ContentCategory[]; }): Promise<DroppedFieldFilter>;
```

#### `judgeStoredFields`

Whether each group holds a field the drop at ingest removes, in the order asked.

```typescript
judgeStoredFields(input: { categories: readonly ContentCategory[]; groups: readonly StoredFieldGroup[]; }): Promise<StoredFieldVerdict[]>;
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

#### `dropLogContent`

Strips the content the project's policy never stores from decoded OTLP `resourceLogs`, in place, before redaction. Throws when the policy cannot be read: store nothing then.

```typescript
dropLogContent(input: { resourceLogs: readonly unknown[]; projectId: string }): Promise<void>;
```

#### `dropMetricContent`

As `dropLogContent`, for the attributes of decoded OTLP `resourceMetrics`.

```typescript
dropMetricContent(input: { resourceMetrics: readonly unknown[]; projectId: string; }): Promise<void>;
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

#### `redactSpans`

Redacts several spans of one tenant in place, each at its own level. Spans that go to the PII model share calls of up to 8,000 characters, so a trace's spans cost one call, not one each.

```typescript
redactSpans(input: { spans: { span: OtlpSpan; resource: OtlpResource | null; piiRedactionLevel: DataPrivacyPiiRedactionLevel; }[]; tenantId: string; }): Promise<void>;
```

#### `evaluatePiiOnModel`

Checks one evaluator or guardrail text on the PII model (ADR-213), billed on a paid plan. `failed` when the model gave no answer; throws `PiiModelPlanRequiredError` without a plan.

```typescript
evaluatePiiOnModel(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel>;
```

#### `evaluatePiiLocally`

Checks one evaluator or guardrail text inside this process, for a project nobody pays the PII model for: never billed and not counted as model usage. Throws `PiiTextTooLongError` past the model's own limit.

```typescript
evaluatePiiLocally(input: PiiLocalEvaluationInput): Promise<PiiLocalEvaluation>;
```

#### `getPiiEvaluationAccess`

Whether the project's organization can run the PII evaluator, for the picker (ADR-213).

```typescript
getPiiEvaluationAccess(input: { projectId: string }): Promise<PiiEvaluationAccess>;
```

#### `turnOnPiiRedaction`

Turns PII redaction on at Essential in the project's own rule where it resolves to off, and answers the level after; a level already on is left as it is (modules/data-privacy/adrs/002).

```typescript
turnOnPiiRedaction(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel>;
```

#### `dropSpanContent`

Strips the content the project's policy never stores; fail-open, never throws.

```typescript
dropSpanContent(input: { span: OtlpSpan; projectId: string }): Promise<SpanContentDropResult>;
```

## REST transport

### `dataPrivacyRest`

|             |                                                  |
| ----------- | ------------------------------------------------ |
| Declared at | `src/transport/data-privacy.rest.ts:30`          |
| Base URL    | `/api/data-privacy`, twin `/api/v1/data-privacy` |
| Addressing  | dated                                            |
| Credential  | organization                                     |
| Versions    | `2026-08-07`                                     |

#### `GET /rules` · `listDataPrivacyRules`

List every data privacy rule the organization stores, at the organization, department, team and project scopes.

Permission `organization:manage`. Declared at `src/transport/data-privacy.rest.ts:35`.

Answers at `/api/data-privacy/rules`, `/api/v1/data-privacy/rules`; also, undocumented, `/api/data-privacy/2026-08-07/rules`, `/api/v1/data-privacy/2026-08-07/rules`, `/api/data-privacy/latest/rules`, `/api/v1/data-privacy/latest/rules`.

```typescript
type Response = z.infer<typeof dataPrivacyRestRuleListSchema>; // ../contract/src/data-privacy.rest.ts:24
```

#### `PUT /rules` · `putDataPrivacyRule`

Write the rule at one target of the organization. A target is a scope plus personalOnly: an organization or department holds a shared rule and a separate personal-only rule for personal projects, and the write replaces only the rule with the same scope and personalOnly value. An organization or department rule needs organization:manage, a team rule team:manage on that team, a project rule project:manage on that project. A control the rule leaves out is inherited from the next rule in the cascade. A key cannot add an API key to an audience.

Gate ≈ `WRITE_ON_SCOPE`. Declared at `src/transport/data-privacy.rest.ts:47`.

Answers at `/api/data-privacy/rules`, `/api/v1/data-privacy/rules`; also, undocumented, `/api/data-privacy/2026-08-07/rules`, `/api/v1/data-privacy/2026-08-07/rules`, `/api/data-privacy/latest/rules`, `/api/v1/data-privacy/latest/rules`.

```typescript
type Body = z.infer<typeof dataPrivacyRestPutRuleSchema>; // ../contract/src/data-privacy.rest.ts:56
type Response = z.infer<typeof dataPrivacyPolicySchema>; // ../contract/src/data-privacy.ts:280
```

#### `DELETE /rules` · `deleteDataPrivacyRule`

Remove the rule with this scope and personalOnly value. The policy is then resolved again from the remaining rules: removing an organization's personal-only rule leaves its shared rule in force on personal projects. Asks the same permission as writing that rule.

Gate ≈ `WRITE_ON_SCOPE`. Declared at `src/transport/data-privacy.rest.ts:68`.

Answers at `/api/data-privacy/rules`, `/api/v1/data-privacy/rules`; also, undocumented, `/api/data-privacy/2026-08-07/rules`, `/api/v1/data-privacy/2026-08-07/rules`, `/api/data-privacy/latest/rules`, `/api/v1/data-privacy/latest/rules`.

```typescript
// Body: dataPrivacyRestRuleTargetSchema, ../contract/src/data-privacy.rest.ts:45
interface Body {
  scope: {
    scopeType: "ORGANIZATION" | "DEPARTMENT" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  personalOnly?: boolean;
}
// Response: dataPrivacyRestRemovedSchema, ../contract/src/data-privacy.rest.ts:63
interface Response {
  success: true;
}
```

#### `GET /projects/:projectId/effective` · `getDataPrivacyEffectivePolicy`

The policy in force on one project after the cascade: project, department, team, organization, then the platform default, each control resolved on its own.

Permission `project:view`. Declared at `src/transport/data-privacy.rest.ts:90`.

Answers at `/api/data-privacy/projects/:projectId/effective`, `/api/v1/data-privacy/projects/:projectId/effective`; also, undocumented, `/api/data-privacy/2026-08-07/projects/:projectId/effective`, `/api/v1/data-privacy/2026-08-07/projects/:projectId/effective`, `/api/data-privacy/latest/projects/:projectId/effective`, `/api/v1/data-privacy/latest/projects/:projectId/effective`.

```typescript
// Params: dataPrivacyRestProjectParamsSchema, ../contract/src/data-privacy.rest.ts:70
interface Params {
  projectId: string;
}
type Response = z.infer<typeof resolvedDataPrivacySchema>; // ../contract/src/data-privacy.ts:221
```

## tRPC transport

### `dataPrivacy`

Contract `../contract/src/data-privacy.trpc.ts:104`, router `src/transport/data-privacy.trpc.ts:56`.

| Procedure                                | Kind     | Gate                                                                                                                                                                                                                                                          | Input                                | Output                      |
| ---------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------- |
| `dataPrivacy.getSnapshot`                | query    | Permission `project:view`                                                                                                                                                                                                                                     | `dataPrivacyProjectScopeSchema`      | `dataPrivacySnapshotSchema` |
| `dataPrivacy.setForScope`                | mutation | Service-authorized: SCOPE_TARGETED_PERMISSIONS; The authorized target is the organization, department, team or project named by `scope`, which the app anchors to this project's organization first — the `projectId` this input also carries is not acted on | inline                               | `dataPrivacyPolicySchema`   |
| `dataPrivacy.removeForScope`             | mutation | Service-authorized: SCOPE_TARGETED_PERMISSIONS; The authorized target is the organization, department, team or project named by `scope`, which the app anchors to this project's organization first — the `projectId` this input also carries is not acted on | inline                               | –                           |
| `dataPrivacy.getOrganizationSnapshot`    | query    | Permission `organization:view`                                                                                                                                                                                                                                | `dataPrivacyOrganizationInputSchema` | `dataPrivacySnapshotSchema` |
| `dataPrivacy.setForOrganizationScope`    | mutation | Gate ≈ `WRITE_ON_ORGANIZATION_SCOPE`                                                                                                                                                                                                                          | inline                               | `dataPrivacyPolicySchema`   |
| `dataPrivacy.removeForOrganizationScope` | mutation | Gate ≈ `WRITE_ON_ORGANIZATION_SCOPE`                                                                                                                                                                                                                          | inline                               | –                           |
| `dataPrivacy.acceptPiiRedactionModel`    | mutation | Permission `organization:manage`                                                                                                                                                                                                                              | `dataPrivacyOrganizationInputSchema` | –                           |
| `dataPrivacy.getPiiRedactionLevel`       | query    | Permission `project:view`                                                                                                                                                                                                                                     | `dataPrivacyProjectScopeSchema`      | inline                      |
| `dataPrivacy.turnOnPiiRedaction`         | mutation | Permission `project:manage`                                                                                                                                                                                                                                   | `dataPrivacyProjectScopeSchema`      | inline                      |

```typescript
// dataPrivacy.getSnapshot
// Input: dataPrivacyProjectScopeSchema, ../contract/src/data-privacy.trpc.ts:25
interface Input {
  projectId: string;
}
type Output = z.infer<typeof dataPrivacySnapshotSchema>; // ../contract/src/data-privacy.snapshot.ts:156

// dataPrivacy.setForScope
// Input: z .object({ ...dataPrivacyScopeTargetInputSchema.shape, ...acceptsPaidPii, config: dataPr… (inline, ../contract/src/data-privacy.trpc.ts:121)
type Output = z.infer<typeof dataPrivacyPolicySchema>; // ../contract/src/data-privacy.ts:280

// dataPrivacy.removeForScope
// Input: inline, ../contract/src/data-privacy.trpc.ts:135
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "DEPARTMENT" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  personalOnly: boolean;
  acceptPaidPii?: boolean;
}

// dataPrivacy.getOrganizationSnapshot
// Input: dataPrivacyOrganizationInputSchema, ../contract/src/data-privacy.trpc.ts:33
interface Input {
  organizationId: string;
}
type Output = z.infer<typeof dataPrivacySnapshotSchema>; // ../contract/src/data-privacy.snapshot.ts:156

// dataPrivacy.setForOrganizationScope
// Input: z .object({ ...dataPrivacyOrganizationScopeTargetInputSchema.shape, ...acceptsPaidPii, co… (inline, ../contract/src/data-privacy.trpc.ts:153)
type Output = z.infer<typeof dataPrivacyPolicySchema>; // ../contract/src/data-privacy.ts:280

// dataPrivacy.removeForOrganizationScope
// Input: inline, ../contract/src/data-privacy.trpc.ts:167
interface Input {
  organizationId: string;
  scope: {
    scopeType: "ORGANIZATION" | "DEPARTMENT" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  personalOnly: boolean;
  acceptPaidPii?: boolean;
}

// dataPrivacy.acceptPiiRedactionModel
type Input = z.infer<typeof dataPrivacyOrganizationInputSchema>; // ../contract/src/data-privacy.trpc.ts:33

// dataPrivacy.getPiiRedactionLevel
type Input = z.infer<typeof dataPrivacyProjectScopeSchema>; // ../contract/src/data-privacy.trpc.ts:25
// Output: inline, ../contract/src/data-privacy.trpc.ts:179
interface Output {
  level: "STRICT" | "ESSENTIAL" | "DISABLED";
}

// dataPrivacy.turnOnPiiRedaction
type Input = z.infer<typeof dataPrivacyProjectScopeSchema>; // ../contract/src/data-privacy.trpc.ts:25
// Output: inline, ../contract/src/data-privacy.trpc.ts:184
interface Output {
  level: "STRICT" | "ESSENTIAL" | "DISABLED";
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `data_privacy_facts` (aggregate `global`)

Declared at `src/eventing/data-privacy-facts.pipeline.ts:31`.

| Kind            | Name                             | Handles                                                                                          | Declared at                                      |
| --------------- | -------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| peer subscriber | `dataPrivacyUsageBillingChanged` | `lw.billing.usage_billing_changed` from [billing](../../../enterprise/modules/billing/README.md) | `src/eventing/data-privacy-facts.pipeline.ts:38` |

### Pipeline `data_privacy_pii_redaction_spend` (aggregate `pii_redaction_spend`)

Declared at `src/eventing/pii-redaction-spend.pipeline.ts:67`. Events: `piiRedactionSpendPricedEventSchema`, `piiChecksMaximumNoticedEventSchema`.

| Kind                | Name                                                         | Handles                                                                                                                                         | Declared at                                       |
| ------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| command             | `recordSpendPriced`                                          | –                                                                                                                                               | `src/eventing/pii-redaction-spend.pipeline.ts:73` |
| command             | `recordChecksMaximumNoticed`                                 | –                                                                                                                                               | `src/eventing/pii-redaction-spend.pipeline.ts:74` |
| process manager     | `piiRedactionSpend`                                          | every 1 d (`PII_REDACTION_SPEND_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `prunePiiRedactionSpend`, `recordPiiRedactionSpend` (outbox) | `src/eventing/pii-redaction-spend.pipeline.ts:75` |
| Postgres projection | `≈ piiRedactionSpendTotalProjection({ store: spendTotals })` | –                                                                                                                                               | `src/eventing/pii-redaction-spend.pipeline.ts:72` |

## Configuration

| Kind   | Leaf                           | Environment variable                 | Declared at                                 |
| ------ | ------------------------------ | ------------------------------------ | ------------------------------------------- |
| secret | `googleApplicationCredentials` | `GOOGLE_APPLICATION_CREDENTIALS`     | `src/app/data-privacy.app.ts:206`           |
| secret | `requestIdKey`                 | `API_KEY_PEPPER`                     | `src/app/data-privacy.app.ts:208`           |
| secret | `requestIdKeyFallback`         | `CREDENTIALS_SECRET`                 | `src/app/data-privacy.app.ts:209`           |
| secret | `requestIdKeyLastFallback`     | `NEXTAUTH_SECRET`                    | `src/app/data-privacy.app.ts:210`           |
| config | `googleDlpDisabled`            | `LANGWATCH_DISABLE_GOOGLE_DLP`       | `../contract/src/data-privacy.config.ts:17` |
| config | `enforcement`                  | `LANGWATCH_DATA_PRIVACY_ENFORCEMENT` | `../contract/src/data-privacy.config.ts:22` |
| config | `nodeEnvironment`              | `NODE_ENV`                           | `../contract/src/data-privacy.config.ts:24` |
| config | `langevalsEndpoint`            | `LANGEVALS_ENDPOINT`                 | `../contract/src/data-privacy.config.ts:26` |
| config | `enablePresidio`               | `LANGWATCH_ENABLE_PRESIDIO`          | `../contract/src/data-privacy.config.ts:28` |
| config | `piiRedactionModelEndpoint`    | `PII_REDACTION_MODEL_ENDPOINT`       | `../contract/src/data-privacy.config.ts:33` |
| config | `isSaas`                       | `IS_SAAS`                            | `../contract/src/data-privacy.config.ts:35` |
| config | `modelDataResidency`           | `MODEL_DATA_RESIDENCY`               | `../contract/src/data-privacy.config.ts:37` |

<!-- readme:generated:end -->
