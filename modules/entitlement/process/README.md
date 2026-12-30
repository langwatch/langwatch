# @langwatch/entitlement-process

The server half of [entitlement](../README.md). What a plan allows, and what has been used and spent against it, so the allowance a banner quotes and the usage a panel shows are the same answer.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("entitlement").withRepositories(entitlementRepositories).withApi(EntitlementModule).withTransports(planTrpcTransport, usageLimitsTrpcTransport, organizationSpendTrpcTransport).withEventing(entitlementUsageWarningEventing).withEventing(usageEventing).withMigrations(…)`, `src/entitlement.module.ts:22`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`EntitlementApi`)

What a plan allows, and what has been used and spent against it. One capability, because the allowance a banner quotes and the reading a usage panel shows have to be the same answer.

Peers call these through the token, declared at `../contract/src/entitlement.api.ts:22`; nothing else in this package is public.

#### `getActivePlan`

```typescript
getActivePlan(input: ResolvePlanInput): Promise<Plan>;
```

#### `getUsage`

```typescript
getUsage(input: GetUsageInput): Promise<UsageStats>;
```

#### `getUsageMonthBreakdown`

This month day by day and project by project, for the usage page.

```typescript
getUsageMonthBreakdown(input: { organizationId: string }): Promise<UsageMonthBreakdown>;
```

#### `countBillableDays`

What the meter counted per project, kind and day of arrival since `fromDay` (`YYYY-MM-DD`, at most 13 months back). Counted on LangWatch Cloud only: a self-hosted install answers none.

```typescript
countBillableDays(input: { organizationId: string; projectIds: readonly string[]; fromDay: string; }): Promise<BillableDayCount[]>;
```

#### `getUsageLimits`

The plan's code and each limit it sets with its count: a staff investigation read (ADR-202). Codes and numbers only, never a plan's display name or a price.

```typescript
getUsageLimits(input: Readonly<{ organizationId: string }>): Promise<OrganizationUsageLimits>;
```

#### `assertWithinUsageLimit`

Throws `ERR_PLAN_LIMIT` (402) once the organization spent its monthly allowance.

```typescript
assertWithinUsageLimit(input: { organizationId: string }): Promise<void>;
```

#### `assertScenarioRunAllowed`

Throws `LimitExceededError` (`scenarioRuns`) once a capped plan's month of runs is spent. `shouldCountRun: false` only asks. `runKey` is the run start's meter key: a run already admitted or metered under it passes again without being counted twice.

```typescript
assertScenarioRunAllowed(input: { organizationId: string; shouldCountRun?: boolean | undefined; runKey?: { projectId: string; deduplicationKey: string } | undefined; }): Promise<void>;
```

#### `sendUsageLimitWarning`

```typescript
sendUsageLimitWarning(input: SendUsageLimitWarningInput): Promise<UsageLimitWarning>;
```

#### `listOrganizationSpend`

```typescript
listOrganizationSpend(input: ListOrganizationSpendInput): Promise<ProjectSpendRollup[]>;
```

#### `requestBound`

The numeric ceiling one request dimension answers under the organization's active plan (enterprise for ENTERPRISE/OPEN_SOURCE, free for FREE/LAUNCH, paid otherwise). `LANGWATCH_REQUEST_BOUNDS` overrides win over tier values.

```typescript
requestBound(input: { key: RequestBoundKey; organizationId: string }): Promise<number>;
```

#### `resolvePlanNextStep`

Where this plan upgrades next, priced from the organization's own model and currency.

```typescript
resolvePlanNextStep(input: Readonly<{ plan: Plan; organizationId: string }>): Promise<PlanNextStep>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `costs`

Contract `../contract/src/entitlement.trpc.ts:49`, router `src/transport/organization-spend.trpc.ts:12`.

| Procedure                                 | Kind  | Gate                           | Input                        | Output |
| ----------------------------------------- | ----- | ------------------------------ | ---------------------------- | ------ |
| `costs.getAggregatedCostsForOrganization` | query | Permission `organization:view` | `aggregatedCostsInputSchema` | inline |

```typescript
// costs.getAggregatedCostsForOrganization
// Input: aggregatedCostsInputSchema, ../contract/src/entitlement.trpc.ts:47
interface Input {
  organizationId: string;
  startDate: number;
  endDate: number;
}
// Output: projectSpendRollupSchema.array() (inline, ../contract/src/entitlement.trpc.ts:52)
```

### `plan`

Contract `../contract/src/entitlement.trpc.ts:17`, router `src/transport/plan.trpc.ts:9`.

| Procedure            | Kind  | Gate                           | Input                                | Output       |
| -------------------- | ----- | ------------------------------ | ------------------------------------ | ------------ |
| `plan.getActivePlan` | query | Permission `organization:view` | `entitlementOrganizationScopeSchema` | `planSchema` |

```typescript
// plan.getActivePlan
// Input: entitlementOrganizationScopeSchema, ../contract/src/entitlement.schemas.ts:17
interface Input {
  organizationId: string;
}
type Output = z.infer<typeof planSchema>; // ../contract/src/plan.ts:62
```

### `limits`

Contract `../contract/src/entitlement.trpc.ts:23`, router `src/transport/usage-limits.trpc.ts:12`.

| Procedure                                   | Kind     | Gate                             | Input                                | Output                      |
| ------------------------------------------- | -------- | -------------------------------- | ------------------------------------ | --------------------------- |
| `limits.getUsage`                           | query    | Permission `organization:view`   | `entitlementOrganizationScopeSchema` | `usageStatsSchema`          |
| `limits.getMonthBreakdown`                  | query    | Permission `organization:manage` | `entitlementOrganizationScopeSchema` | `usageMonthBreakdownSchema` |
| `limits.checkAndSendUsageLimitNotification` | mutation | Permission `organization:manage` | `sendUsageLimitWarningInputSchema`   | `usageLimitWarningSchema`   |

```typescript
// limits.getUsage
type Input = z.infer<typeof entitlementOrganizationScopeSchema>; // ../contract/src/entitlement.schemas.ts:17
type Output = z.infer<typeof usageStatsSchema>; // ../contract/src/usage.ts:108

// limits.getMonthBreakdown
type Input = z.infer<typeof entitlementOrganizationScopeSchema>; // ../contract/src/entitlement.schemas.ts:17
type Output = z.infer<typeof usageMonthBreakdownSchema>; // ../contract/src/usage.ts:178

// limits.checkAndSendUsageLimitNotification
// Input: sendUsageLimitWarningInputSchema, ../contract/src/entitlement.schemas.ts:43
interface Input {
  organizationId: string;
  currentMonthMessagesCount: number;
  maxMonthlyUsageLimit: number;
}
// Output: usageLimitWarningSchema, ../contract/src/entitlement.schemas.ts:55
interface Output {
  sent: boolean;
  notificationId?: string;
  sentAt?: unknown | null;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `entitlement_usage_warning` (aggregate `global`)

Declared at `src/eventing/entitlement-usage-warning.pipeline.ts:31`.

| Kind            | Name                           | Handles                                                                                       | Declared at                                             |
| --------------- | ------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| process manager | `entitlementUsageWarningSweep` | every 1 d (`USAGE_WARNING_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/entitlement-usage-warning.pipeline.ts:36` |

### Pipeline `entitlement` (aggregate `entitlement_organization`)

Declared at `src/eventing/usage.pipeline.ts:114`. Events: `monthCountedEventSchema`, `limitReachedEventSchema`, `limitClearedEventSchema`, `usageThresholdCrossedEventSchema`, `scenarioRunsCountedEventSchema`, `scenarioRunsThresholdReachedEventSchema`, `scenarioRunGraceEndedEventSchema`.

The chain builds early when `!billableEventsMeter` (`src/eventing/usage.pipeline.ts:183`); the rows built only past that return say so. The caller's arguments decide which role gets which build.

| Kind                  | Name                                                                                           | Handles                                                               | Declared at                          | Built                |
| --------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------ | -------------------- |
| command               | –                                                                                              | –                                                                     | `src/eventing/usage.pipeline.ts:145` | always               |
| command               | `recordLimitDecision`                                                                          | –                                                                     | `src/eventing/usage.pipeline.ts:157` | always               |
| command               | `recordUsageWarning`                                                                           | –                                                                     | `src/eventing/usage.pipeline.ts:158` | always               |
| command               | –                                                                                              | –                                                                     | `src/eventing/usage.pipeline.ts:159` | always               |
| command               | `recordScenarioRunsThreshold`                                                                  | –                                                                     | `src/eventing/usage.pipeline.ts:172` | always               |
| command               | –                                                                                              | –                                                                     | `src/eventing/usage.pipeline.ts:173` | always               |
| process manager       | `refusedOrganizations`                                                                         | intents `countMonth`, `recordLimitDecision`                           | `src/eventing/usage.pipeline.ts:186` | past the early build |
| process manager       | `scenarioRunNotices`                                                                           | intents `recordScenarioRunGraceEnded`, `recordScenarioRunsThreshold`  | `src/eventing/usage.pipeline.ts:197` | past the early build |
| peer subscriber       | `traceUsageSpan`                                                                               | `lw.obs.trace.span_received` from [trace](../../trace/README.md)      | `src/eventing/usage.pipeline.ts:178` | always               |
| peer subscriber       | `traceUsageMonthIds`                                                                           | `lw.trace.month_trace_ids_listed` from [trace](../../trace/README.md) | `src/eventing/usage.pipeline.ts:179` | always               |
| upcasts               | –                                                                                              | –                                                                     | `src/eventing/usage.pipeline.ts:128` | always               |
| global map projection | `≈ BillableEventsMeterProjection.create(billableEventsMeter).build()`                          | –                                                                     | `src/eventing/usage.pipeline.ts:214` | past the early build |
| lane aliases          | `≈ [ { from: "global:reactor:billingMeterDispatch", to: { jobType: "reactor", lane: "usageMe…` | –                                                                     | `src/eventing/usage.pipeline.ts:222` | past the early build |

## Configuration

| Kind   | Leaf            | Environment variable       | Declared at                                |
| ------ | --------------- | -------------------------- | ------------------------------------------ |
| config | `requestBounds` | `LANGWATCH_REQUEST_BOUNDS` | `../contract/src/entitlement.config.ts:20` |
| config | `isSaas`        | `IS_SAAS`                  | `../contract/src/entitlement.config.ts:22` |

<!-- readme:generated:end -->
