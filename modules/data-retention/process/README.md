# @langwatch/data-retention-process

The server half of [data-retention](../README.md). Data retention: the retention policy per scope, the pins that keep data past it, and its metering.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("data-retention").withRepositories(dataRetentionRepositories).withApi(DataRetentionModule).withTransports(dataRetentionTrpcTransport).withEventing(dataRetentionSeatPolicyEventing).withEventing(dataRetentionFactsEventing).withEventing(retentionExtensionEventing).withEventing(retentionStorageReportEventing).withEventing(retentionDriftEventing).withTasks(…).withMigrations(…)`, `src/data-retention.module.ts:28`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`DataRetentionApi`)

The callable server boundary for retention policy, pins, and metering.

Peers call these through the token, declared at `../contract/src/data-retention.api.ts:35`; nothing else in this package is public.

#### `getPlatformDefaultRetentionDays`

The days a row with no override in its cascade is kept for, which is this deployment's own fact: a peer stamping a TTL reads it here rather than claiming `LANGWATCH_DEFAULT_RETENTION_DAYS` a second time.

```typescript
getPlatformDefaultRetentionDays(): number;
```

#### `getResolvedForProject`

```typescript
getResolvedForProject(input: { projectId: string }): Promise<ResolvedRetention>;
```

#### `getRetentionDays`

```typescript
getRetentionDays(input: { projectId: string; category: RetentionCategory }): Promise<number>;
```

#### `listOrganizationRules`

```typescript
listOrganizationRules(input: { organizationId: string }): Promise<RetentionPolicy[]>;
```

#### `setForScope`

The system write, for a plan change that resets an organization's window.

```typescript
setForScope(input: { organizationId: string; scope: ScopeAssignment; category: RetentionCategory; retentionDays: number; }): Promise<RetentionPolicy>;
```

#### `applyGrowthRetention`

Gives an organization whose Growth plan starts without a payment the retention a paid start gives: the days Growth includes where no organization rule is set. Every rule it has stays.

```typescript
applyGrowthRetention(input: { organizationId: string }): Promise<void>;
```

#### `pin`

```typescript
pin(input: PinTraceInput): Promise<PinnedTrace>;
```

#### `unpin`

```typescript
unpin(input: UnpinTraceInput): Promise<void>;
```

#### `autoPin`

```typescript
autoPin(input: UnpinTraceInput): Promise<PinnedTrace>;
```

#### `autoUnpin`

```typescript
autoUnpin(input: UnpinTraceInput): Promise<void>;
```

#### `isPinned`

```typescript
isPinned(input: UnpinTraceInput): Promise<boolean>;
```

#### `findPin`

```typescript
findPin(input: UnpinTraceInput): Promise<PinnedTrace | null>;
```

#### `listByProject`

```typescript
listByProject(input: { projectId: string }): Promise<PinnedTrace[]>;
```

#### `getPinnedTraceIds`

```typescript
getPinnedTraceIds(input: { projectId: string }): Promise<string[]>;
```

#### `getRetroactiveMutationProgress`

```typescript
getRetroactiveMutationProgress(input: RetroactiveMutationProjectInput): Promise<RetroactiveMutationProgress[]>;
```

#### `raiseIdIndexRetention`

Raises one ClickHouse target's id index rows to each tenant's current retention, never lowering one; run per target after its index is filled and before its marker is written, so a retention lengthened mid-fill leaves no short-lived row (Q4, id-index-2026-10-10.md).

```typescript
raiseIdIndexRetention(input: IdIndexRetentionRaiseInput): Promise<{ tables: string[] }>;
```

#### `countStoredRetention`

Each named project's stored rows per table and stamped days, beside its setting now. Reads every partition of every table with a retention column, so it takes a bounded set of projects. What is not read by `deadlineAtMs` is named in `unread`.

```typescript
countStoredRetention(input: { projectIds: readonly string[]; deadlineAtMs: number; }): Promise<StoredRetentionReport>;
```

#### `getTotalStorageBytes`

```typescript
getTotalStorageBytes(input: StorageMeterTenantInput): Promise<number>;
```

#### `getTotalStorageBytesForTenants`

```typescript
getTotalStorageBytesForTenants(input: StorageMeterTenantsInput): Promise<number>;
```

#### `getPolicySnapshot`

The retention settings surface. The door authorises each scope write on its target; these refuse a target outside `organizationId` and plan-gate on it. Without `organizationId` they take the organisation the approved target's own row places it in.

```typescript
getPolicySnapshot(input: { projectId: string } & RetentionCallerInput): Promise<RetentionPolicySnapshot>;
```

#### `getScopeStorageUsage`

```typescript
getScopeStorageUsage(input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput): Promise<RetentionStorageUsage>;
```

#### `getStoredPastRetention`

```typescript
getStoredPastRetention(input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput): Promise<StoredPastRetention>;
```

#### `applyScopeRetentionToStoredData`

Asks the worker to rewrite every project's stored rows under the scope to its period.

```typescript
applyScopeRetentionToStoredData(input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput): Promise<void>;
```

#### `getOrganizationStorageEstimate`

Asked `subscription:upgrade` at the door; the total spans all the organization's projects.

```typescript
getOrganizationStorageEstimate(input: { organizationId: string; }): Promise<OrganizationStorageEstimate>;
```

#### `getOrganizationRetention`

Asked `organization:view` at the door: the organization rule's traces days, or the default.

```typescript
getOrganizationRetention(input: { organizationId: string }): Promise<OrganizationRetention>;
```

#### `previewScopeRemoval`

```typescript
previewScopeRemoval(input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput): Promise<ResolvedRetention>;
```

#### `changeScopeRetention`

```typescript
changeScopeRetention(input: { organizationId?: string; scope: ScopeAssignment; category: RetentionCategory; retentionDays: number; } & RetentionCallerInput): Promise<RetentionPolicy>;
```

#### `changeBilledScopeRetention`

Asked `subscription:manage` at the door: any length, a billed one included.

```typescript
changeBilledScopeRetention(input: { organizationId: string; scope: ScopeAssignment; category: RetentionCategory; retentionDays: number; } & RetentionCallerInput): Promise<RetentionPolicy>;
```

#### `removeForScope`

```typescript
removeForScope(input: { organizationId?: string; scope: ScopeAssignment; category: RetentionCategory; } & RetentionCallerInput): Promise<void>;
```

#### `applyRetentionToExistingData`

Rewrites the project's existing rows to the retention the cascade resolves, never to a caller-supplied value: a `project:update` caller must not be able to contract data to any number it names.

```typescript
applyRetentionToExistingData(input: { projectId: string; category: RetentionCategory } & RetentionCallerInput): Promise<{ tables: string[]; appliedRetentionDays: number }>;
```

#### `killRetroactiveMutation`

```typescript
killRetroactiveMutation(input: KillRetroactiveMutationInput & RetentionCallerInput): Promise<void>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `dataRetention`

Contract `../contract/src/data-retention.trpc.ts:82`, router `src/transport/data-retention.trpc.ts:28`.

| Procedure                                       | Kind     | Gate                              | Input                                    | Output                                   |
| ----------------------------------------------- | -------- | --------------------------------- | ---------------------------------------- | ---------------------------------------- |
| `dataRetention.getRules`                        | query    | Permission `project:view`         | `retentionProjectScopeSchema`            | `retentionPolicySnapshotSchema`          |
| `dataRetention.setForScope`                     | mutation | Gate ≈ `WRITE_ON_SCOPE`           | inline                                   | `retentionPolicySchema`                  |
| `dataRetention.setBilledForScope`               | mutation | Permission `subscription:manage`  | inline                                   | `retentionPolicySchema`                  |
| `dataRetention.previewScopeRemoval`             | query    | Gate ≈ `WRITE_ON_SCOPE`           | `retentionScopeWriteInputSchema`         | `resolvedRetentionSchema`                |
| `dataRetention.removeForScope`                  | mutation | Gate ≈ `WRITE_ON_SCOPE`           | inline                                   | –                                        |
| `dataRetention.triggerRetroactiveUpdate`        | mutation | Permission `project:update`       | `retentionTriggerRetroactiveInputSchema` | `retroactiveRetentionUpdateResultSchema` |
| `dataRetention.getMutationProgress`             | query    | Permission `traces:view`          | `retroactiveMutationProjectInputSchema`  | inline                                   |
| `dataRetention.killMutation`                    | mutation | Permission `project:update`       | `killRetroactiveMutationInputSchema`     | –                                        |
| `dataRetention.getScopeStorageUsage`            | query    | Permission `traces:view`          | `retentionScopeTargetInputSchema`        | `retentionStorageUsageSchema`            |
| `dataRetention.getStoredPastRetention`          | query    | Gate ≈ `WRITE_ON_SCOPE`           | `retentionScopeTargetInputSchema`        | `storedPastRetentionSchema`              |
| `dataRetention.applyScopeRetentionToStoredData` | mutation | Gate ≈ `WRITE_ON_SCOPE`           | `retentionScopeWriteInputSchema`         | –                                        |
| `dataRetention.getOrganizationStorageEstimate`  | query    | Permission `subscription:upgrade` | inline                                   | `organizationStorageEstimateSchema`      |
| `dataRetention.getOrganizationRetention`        | query    | Permission `organization:view`    | inline                                   | `organizationRetentionSchema`            |

```typescript
// dataRetention.getRules
// Input: retentionProjectScopeSchema, ../contract/src/data-retention.trpc.ts:35
interface Input {
  projectId: string;
}
type Output = z.infer<typeof retentionPolicySnapshotSchema>; // ../contract/src/data-retention.snapshot.ts:99

// dataRetention.setForScope
// Input: inline, ../contract/src/data-retention.trpc.ts:99
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  organizationId?: string;
  category: "traces" | "scenarios" | "experiments";
  retentionDays: 0 | number;
}
// Output: retentionPolicySchema, ../contract/src/data-retention.ts:278
interface Output {
  id: string;
  organizationId: string;
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
  category: "traces" | "scenarios" | "experiments";
  retentionDays: 0 | number;
  createdAt: unknown;
  updatedAt: unknown;
}

// dataRetention.setBilledForScope
// Input: inline, ../contract/src/data-retention.trpc.ts:113
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  organizationId: string;
  category: "traces" | "scenarios" | "experiments";
  retentionDays: 0 | number;
}
type Output = z.infer<typeof retentionPolicySchema>; // ../contract/src/data-retention.ts:278

// dataRetention.previewScopeRemoval
// Input: retentionScopeWriteInputSchema, ../contract/src/data-retention.trpc.ts:70
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  organizationId?: string;
}
// Output: resolvedRetentionSchema, ../contract/src/data-retention.ts:301
interface Output {
  traces: number;
  scenarios: number;
  experiments: number;
}

// dataRetention.removeForScope
// Input: inline, ../contract/src/data-retention.trpc.ts:134
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  };
  organizationId?: string;
  category: "traces" | "scenarios" | "experiments";
}

// dataRetention.triggerRetroactiveUpdate
// Input: retentionTriggerRetroactiveInputSchema, ../contract/src/data-retention.trpc.ts:80
interface Input {
  projectId: string;
  category: "traces" | "scenarios" | "experiments";
}
// Output: retroactiveRetentionUpdateResultSchema, ../contract/src/data-retention.ts:370
interface Output {
  tables: string[];
  appliedRetentionDays: number;
}

// dataRetention.getMutationProgress
// Input: retroactiveMutationProjectInputSchema, ../contract/src/data-retention.ts:216
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/data-retention.trpc.ts:144
type Output = {
  mutationId: string;
  table: string;
  isDone: boolean;
  partsToDo: number;
  createTime: string;
  category: "traces" | "scenarios" | "experiments" | null;
}[];

// dataRetention.killMutation
// Input: killRetroactiveMutationInputSchema, ../contract/src/data-retention.ts:247
interface Input {
  projectId: string;
  mutationId: string;
}

// dataRetention.getScopeStorageUsage
// Input: retentionScopeTargetInputSchema, ../contract/src/data-retention.trpc.ts:56
interface Input {
  projectId: string;
  scope: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  };
}
// Output: retentionStorageUsageSchema, ../contract/src/data-retention.snapshot.ts:114
interface Output {
  totalBytes: number;
  projectCount: number;
}

// dataRetention.getStoredPastRetention
type Input = z.infer<typeof retentionScopeTargetInputSchema>; // ../contract/src/data-retention.trpc.ts:56
type Output = z.infer<typeof storedPastRetentionSchema>; // ../contract/src/data-retention.snapshot.ts:143

// dataRetention.applyScopeRetentionToStoredData
type Input = z.infer<typeof retentionScopeWriteInputSchema>; // ../contract/src/data-retention.trpc.ts:70

// dataRetention.getOrganizationStorageEstimate
// Input: inline, ../contract/src/data-retention.trpc.ts:169
interface Input {
  organizationId: string;
}
// Output: organizationStorageEstimateSchema, ../contract/src/data-retention.snapshot.ts:159
interface Output {
  totalBytes: number;
  coveredDays: number;
}

// dataRetention.getOrganizationRetention
// Input: inline, ../contract/src/data-retention.trpc.ts:174
interface Input {
  organizationId: string;
}
// Output: organizationRetentionSchema, ../contract/src/data-retention.snapshot.ts:170
interface Output {
  retentionDays: number;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `data_retention_facts` (aggregate `data_retention_project`)

Declared at `src/eventing/data-retention-facts.pipeline.ts:75`. Events: `retentionAppliedToExistingDataEventSchema`, `dataRetentionTraceRowsErasedEventSchema`, `dataRetentionTraceRowsEraseFailedEventSchema`.

| Kind            | Name                                   | Handles                                                              | Declared at                                        |
| --------------- | -------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------- |
| command         | `recordRetentionAppliedToExistingData` | –                                                                    | `src/eventing/data-retention-facts.pipeline.ts:84` |
| command         | `recordTraceRowsErased`                | –                                                                    | `src/eventing/data-retention-facts.pipeline.ts:88` |
| command         | `recordTraceRowsEraseFailed`           | –                                                                    | `src/eventing/data-retention-facts.pipeline.ts:89` |
| peer subscriber | `eraseTraceRows`                       | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/data-retention-facts.pipeline.ts:90` |

### Pipeline `data_retention_seat_policy` (aggregate `global`)

Declared at `src/eventing/data-retention-seat-policy.pipeline.ts:32`.

| Kind            | Name                          | Handles                                                                                         | Declared at                                              |
| --------------- | ----------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| peer subscriber | `dataRetentionSeatActivation` | `lw.billing.subscription_started` from [billing](../../../enterprise/modules/billing/README.md) | `src/eventing/data-retention-seat-policy.pipeline.ts:38` |

### Pipeline `data_retention_drift_check` (aggregate `data_retention_drift`)

Declared at `src/eventing/retention-drift.pipeline.ts:37`. Events: `retentionDriftDetectedEventSchema`.

| Kind            | Name                  | Handles                                                                                   | Declared at                                   |
| --------------- | --------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------- |
| command         | –                     | –                                                                                         | `src/eventing/retention-drift.pipeline.ts:42` |
| process manager | `retentionDriftCheck` | every 1 d (`RETENTION_DRIFT_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/retention-drift.pipeline.ts:47` |

### Pipeline `data_retention_extension` (aggregate `data_retention_extension`)

Declared at `src/eventing/retention-extension.pipeline.ts:58`. Events: `retentionExtendedEventSchema`, `retentionAppliedEventSchema`, `storedRetentionApplyRequestedEventSchema`, `retentionPolicyChangedEventSchema`.

| Kind                | Name                                                                       | Handles                            | Declared at                                       |
| ------------------- | -------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| command             | `recordRetentionExtension`                                                 | –                                  | `src/eventing/retention-extension.pipeline.ts:69` |
| command             | `requestStoredRetentionApply`                                              | –                                  | `src/eventing/retention-extension.pipeline.ts:70` |
| command             | `recordRetentionPolicyChange`                                              | –                                  | `src/eventing/retention-extension.pipeline.ts:71` |
| command             | –                                                                          | –                                  | `src/eventing/retention-extension.pipeline.ts:72` |
| process manager     | `retentionExtensionApply`                                                  | intents `applyToProjects` (outbox) | `src/eventing/retention-extension.pipeline.ts:77` |
| Postgres projection | `≈ createRetentionApplyStatusProjection({ store: deps.applyStatusStore })` | –                                  | `src/eventing/retention-extension.pipeline.ts:68` |

### Pipeline `data_retention_storage_report` (aggregate `data_retention_storage`)

Declared at `src/eventing/retention-storage-report.pipeline.ts:55`. Events: `retentionStorageMeasuredEventSchema`.

| Kind            | Name                      | Handles                                                                                            | Declared at                                            |
| --------------- | ------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| command         | –                         | –                                                                                                  | `src/eventing/retention-storage-report.pipeline.ts:60` |
| process manager | `retentionStorageReport`  | every 1 d (`RETENTION_STORAGE_REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/retention-storage-report.pipeline.ts:65` |
| process manager | `retentionStorageBilling` | intents `bill` (outbox)                                                                            | `src/eventing/retention-storage-report.pipeline.ts:78` |

### Tasks

Run by the tasks process, before serve.

| Task                       | Class                        | Declared at                                     |
| -------------------------- | ---------------------------- | ----------------------------------------------- |
| `retention-storage-report` | `RetentionStorageReportTask` | `src/tasks/retention-storage-report.task.ts:15` |
| `retention-drift-check`    | `RetentionDriftCheckTask`    | `src/tasks/retention-drift-check.task.ts:14`    |
| `stored-retention-repair`  | `StoredRetentionRepairTask`  | `src/tasks/stored-retention-repair.task.ts:22`  |

## Configuration

| Kind   | Leaf                  | Environment variable               | Declared at                                   |
| ------ | --------------------- | ---------------------------------- | --------------------------------------------- |
| config | `platformDefaultDays` | `LANGWATCH_DEFAULT_RETENTION_DAYS` | `../contract/src/data-retention.config.ts:15` |
| config | `isSaas`              | `IS_SAAS`                          | `../contract/src/data-retention.config.ts:17` |
| config | `nodeEnvironment`     | `NODE_ENV`                         | `../contract/src/data-retention.config.ts:19` |

<!-- readme:generated:end -->
