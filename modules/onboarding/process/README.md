# @langwatch/onboarding-process

The server half of [onboarding](../README.md). Onboarding: the guided paths a new project follows and the steps it has recorded.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("onboarding").withApi(OnboardingModule).withTransports(onboardingTrpcTransport, integrationsChecksTrpcTransport, onboardingRest).withEventing(guidedOnboardingLifecycleEventing).provideMiddlewareContext(…)`, `src/onboarding.module.ts:15`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`OnboardingApi`)

The onboarding capability. Operations arrive with the port of the process half.

Peers call these through the token, declared at `../contract/src/onboarding.api.ts:36`; nothing else in this package is public.

#### `getGuidedState`

```typescript
getGuidedState(input: Readonly<{ organizationId: string; userId: string | null }>): Promise<GuidedOnboardingStateWithVariant>;
```

#### `recordPaths`

```typescript
recordPaths(input: OnboardingCallerInput & Readonly<{ paths: readonly string[] }>): Promise<GuidedOnboardingState>;
```

#### `recordProvider`

```typescript
recordProvider(input: OnboardingCallerInput & Readonly<{ provider: string; model: string }>): Promise<GuidedOnboardingState>;
```

#### `recordProviderSkipped`

```typescript
recordProviderSkipped(input: OnboardingCallerInput): Promise<GuidedOnboardingState>;
```

#### `recordProviderPromptDismissed`

```typescript
recordProviderPromptDismissed(input: OnboardingCallerInput): Promise<GuidedOnboardingState>;
```

#### `recordVirtualKeyReveal`

```typescript
recordVirtualKeyReveal(input: OnboardingCallerInput & Readonly<{ name: string; preview: string; revealId: string }>): Promise<GuidedOnboardingState>;
```

#### `recordTour`

```typescript
recordTour(input: OnboardingCallerInput & Readonly<{ status: "completed" | "skipped" | "replayed" }>): Promise<GuidedOnboardingState>;
```

#### `beginPath`

```typescript
beginPath(input: OnboardingCallerInput & Readonly<{ path: string }>): Promise<GuidedOnboardingStateWithInstance>;
```

#### `completePath`

```typescript
completePath(input: Readonly<{ organizationId: string; userId: string | null; path: string }>): Promise<GuidedOnboardingState>;
```

#### `recordLangyStart`

The start picked on Langy's governance opener; called with a project credential.

```typescript
recordLangyStart(input: Readonly<{ organizationId: string; userId: string | null; start: LangyStart }>): Promise<GuidedOnboardingState>;
```

#### `attachConversation`

```typescript
attachConversation(input: OnboardingCallerInput & Readonly<{ conversationId: string }>): Promise<GuidedOnboardingState>;
```

#### `initializeOrganization`

The sign-up ceremony; the organization module carries it out.

```typescript
initializeOrganization(input: OnboardingInitializeOrganizationInput, by: OnboardingSignUpCaller): Promise<OrganizationInitialized>;
```

#### `recordIntegrationMethod`

```typescript
recordIntegrationMethod(input: Readonly<{ userId: string; selection: OnboardingIntegrationMethod }>): void;
```

#### `getGuidedStateByProject`

Throws `project_not_found` when the project is gone.

```typescript
getGuidedStateByProject(input: Readonly<{ projectId: string }>): Promise<GuidedOnboardingForProject>;
```

## REST transport

### `onboardingRest`

|             |                                              |
| ----------- | -------------------------------------------- |
| Declared at | `src/transport/onboarding.rest.ts:28`        |
| Base URL    | `/api/onboarding`, twin `/api/v1/onboarding` |
| Addressing  | dated                                        |
| Credential  | project                                      |
| Versions    | `2026-08-07`                                 |

#### `GET /guided` · `getApiOnboardingGuided`

Read the guided onboarding state of this project's organization: the paths picked in order, the one being set up, the ones done, the provider connected, and where the tour stands.

Permission `project:view`. Hidden from the OpenAPI document. Declared at `src/transport/onboarding.rest.ts:32`.

Answers at `/api/onboarding/guided`, `/api/v1/onboarding/guided`; also, undocumented, `/api/onboarding/2026-08-07/guided`, `/api/v1/onboarding/2026-08-07/guided`, `/api/onboarding/latest/guided`, `/api/v1/onboarding/latest/guided`.

```typescript
type Response = z.infer<typeof guidedStateWithVariantOutputSchema>; // ../contract/src/onboarding.trpc.ts:82
```

#### `POST /guided/paths/:path/complete` · `postApiOnboardingGuidedPathComplete`

Mark one guided onboarding path as done for this project's organization. Idempotent: completing a path twice changes nothing. An unknown path is refused with guided_onboarding_path_unknown.

Permission `traces:create`. Hidden from the OpenAPI document. Declared at `src/transport/onboarding.rest.ts:44`.

Answers at `/api/onboarding/guided/paths/:path/complete`, `/api/v1/onboarding/guided/paths/:path/complete`; also, undocumented, `/api/onboarding/2026-08-07/guided/paths/:path/complete`, `/api/v1/onboarding/2026-08-07/guided/paths/:path/complete`, `/api/onboarding/latest/guided/paths/:path/complete`, `/api/v1/onboarding/latest/guided/paths/:path/complete`.

```typescript
// Params: guidedPathRestParamsSchema, ../contract/src/onboarding-schemas.ts:159
interface Params {
  path: string;
}
// Body: guidedPathCompleteRestInputSchema, ../contract/src/onboarding-schemas.ts:167
type Body = Record<string, unknown>;
type Response = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64
```

#### `POST /guided/start/:start` · `postApiOnboardingGuidedStart`

Record the start the person picked on Langy's governance opener: coding or call. A call records the choice only; it books nothing.

Permission `traces:create`. Hidden from the OpenAPI document. Declared at `src/transport/onboarding.rest.ts:63`.

Answers at `/api/onboarding/guided/start/:start`, `/api/v1/onboarding/guided/start/:start`; also, undocumented, `/api/onboarding/2026-08-07/guided/start/:start`, `/api/v1/onboarding/2026-08-07/guided/start/:start`, `/api/onboarding/latest/guided/start/:start`, `/api/v1/onboarding/latest/guided/start/:start`.

```typescript
// Params: guidedStartRestParamsSchema, ../contract/src/onboarding-schemas.ts:176
interface Params {
  start: "coding" | "call";
}
// Body: guidedStartRestInputSchema, ../contract/src/onboarding-schemas.ts:184
type Body = Record<string, unknown>;
type Response = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64
```

## tRPC transport

### `integrationsChecks`

Contract `../contract/src/onboarding.trpc.ts:187`, router `src/transport/integrations-checks.trpc.ts:22`.

| Procedure                           | Kind  | Gate                        | Input  | Output                          |
| ----------------------------------- | ----- | --------------------------- | ------ | ------------------------------- |
| `integrationsChecks.getCheckStatus` | query | Permission `project:update` | inline | `integrationsCheckStatusSchema` |

```typescript
// integrationsChecks.getCheckStatus
// Input: inline, ../contract/src/onboarding.trpc.ts:189
interface Input {
  projectId: string;
}
type Output = z.infer<typeof integrationsCheckStatusSchema>; // ../contract/src/onboarding.responses.ts:82
```

### `onboarding`

Contract `../contract/src/onboarding.trpc.ts:127`, router `src/transport/onboarding.trpc.ts:28`.

| Procedure                                  | Kind     | Gate                                                                                                                                                           | Input                                         | Output                                |
| ------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------- |
| `onboarding.getGuidedState`                | query    | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `organizationIdInputSchema`                   | `guidedStateWithVariantOutputSchema`  |
| `onboarding.recordPaths`                   | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `recordPathsInputSchema`                      | `guidedStateOutputSchema`             |
| `onboarding.recordProvider`                | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `recordProviderInputSchema`                   | `guidedStateOutputSchema`             |
| `onboarding.recordProviderSkipped`         | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `organizationIdInputSchema`                   | `guidedStateOutputSchema`             |
| `onboarding.recordProviderPromptDismissed` | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `organizationIdInputSchema`                   | `guidedStateOutputSchema`             |
| `onboarding.recordVirtualKeyReveal`        | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `recordVirtualKeyRevealInputSchema`           | `guidedStateOutputSchema`             |
| `onboarding.recordTour`                    | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `recordTourInputSchema`                       | `guidedStateOutputSchema`             |
| `onboarding.beginPath`                     | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `guidedPathInputSchema`                       | `guidedStateWithInstanceOutputSchema` |
| `onboarding.completePath`                  | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `guidedPathInputSchema`                       | `guidedStateOutputSchema`             |
| `onboarding.attachConversation`            | mutation | Service-authorized: organization:view; guided-onboarding state is the organization's own; the app authorizes the exact organizationId before any read or write | `attachConversationInputSchema`               | `guidedStateOutputSchema`             |
| `onboarding.initializeOrganization`        | mutation | No permission: onboarding runs before the user belongs to any organization                                                                                     | `onboardingInitializeOrganizationInputSchema` | `organizationInitializedSchema`       |
| `onboarding.setIntegrationMethod`          | mutation | No permission: onboarding runs before the user belongs to any organization                                                                                     | `setIntegrationMethodInputSchema`             | `onboardingWriteAckSchema`            |

```typescript
// onboarding.getGuidedState
// Input: organizationIdInputSchema, ../contract/src/onboarding.trpc.ts:21
interface Input {
  organizationId: string;
}
type Output = z.infer<typeof guidedStateWithVariantOutputSchema>; // ../contract/src/onboarding.trpc.ts:82

// onboarding.recordPaths
// Input: recordPathsInputSchema, ../contract/src/onboarding.trpc.ts:27
interface Input {
  organizationId: string;
  paths: string[];
}
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.recordProvider
// Input: recordProviderInputSchema, ../contract/src/onboarding.trpc.ts:36
interface Input {
  organizationId: string;
  provider: string;
  model: string;
}
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.recordProviderSkipped
type Input = z.infer<typeof organizationIdInputSchema>; // ../contract/src/onboarding.trpc.ts:21
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.recordProviderPromptDismissed
type Input = z.infer<typeof organizationIdInputSchema>; // ../contract/src/onboarding.trpc.ts:21
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.recordVirtualKeyReveal
// Input: recordVirtualKeyRevealInputSchema, ../contract/src/onboarding.trpc.ts:46
interface Input {
  organizationId: string;
  name: string;
  preview: string;
  revealId: string;
}
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.recordTour
// Input: recordTourInputSchema, ../contract/src/onboarding.trpc.ts:51
interface Input {
  organizationId: string;
  status: "completed" | "skipped" | "replayed";
}
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.beginPath
// Input: guidedPathInputSchema, ../contract/src/onboarding.trpc.ts:54
interface Input {
  organizationId: string;
  path: string;
}
type Output = z.infer<typeof guidedStateWithInstanceOutputSchema>; // ../contract/src/onboarding.trpc.ts:73

// onboarding.completePath
type Input = z.infer<typeof guidedPathInputSchema>; // ../contract/src/onboarding.trpc.ts:54
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.attachConversation
// Input: attachConversationInputSchema, ../contract/src/onboarding.trpc.ts:62
interface Input {
  organizationId: string;
  conversationId: string;
}
type Output = z.infer<typeof guidedStateOutputSchema>; // ../contract/src/onboarding.trpc.ts:64

// onboarding.initializeOrganization
type Input = z.infer<typeof onboardingInitializeOrganizationInputSchema>; // ../contract/src/onboarding.trpc.ts:118
// Output: organizationInitializedSchema, ../contract/src/onboarding.responses.ts:29
interface Output {
  success: true;
  teamSlug: string;
  teamName: string;
  teamId: string;
  organizationId: string;
  projectSlug: string | null;
  grantsConfirmed: boolean;
}

// onboarding.setIntegrationMethod
// Input: setIntegrationMethodInputSchema, ../contract/src/onboarding.trpc.ts:123
interface Input {
  integrationMethod: "via-claude-code" | "via-platform" | "via-claude-desktop" | "manually";
}
// Output: onboardingWriteAckSchema, ../contract/src/onboarding.responses.ts:38
interface Output {
  success: true;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `guided_onboarding_lifecycle` (aggregate `guided_onboarding`)

Declared at `src/eventing/guided-onboarding-lifecycle.pipeline.ts:39`. Events: `guidedOnboardingRecordedEventSchema`, `onboardingVariantAssignedEventSchema`.

| Kind    | Name                              | Handles | Declared at                                               |
| ------- | --------------------------------- | ------- | --------------------------------------------------------- |
| command | `recordGuidedOnboarding`          | –       | `src/eventing/guided-onboarding-lifecycle.pipeline.ts:44` |
| command | `recordOnboardingVariantAssigned` | –       | `src/eventing/guided-onboarding-lifecycle.pipeline.ts:45` |

## Configuration

| Kind   | Leaf     | Environment variable | Declared at                              |
| ------ | -------- | -------------------- | ---------------------------------------- |
| config | `isSaas` | `IS_SAAS`            | `../contract/src/onboarding.config.ts:4` |

<!-- readme:generated:end -->
