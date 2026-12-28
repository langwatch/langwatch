# @langwatch/staff-access-process

The server half of [staff-access](../README.md). It enrols an operator's coding agent with a passkey, takes its access requests, verifies the passkey approval over a hash of what the approval page shows, redeems an approved request once into a one-hour key pinned to one address, and writes a trail row before every request that key makes. See [ADR-202](../../../dev/docs/adr/202-ops-agent-access.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("staff-access").withRepositories(staffAccessRepositories).withChannels(staffAccessChannels).withApi(StaffAccessModule).withTransports(staffAccessRest, staffAccessTrpcTransport).provideMiddlewareBindings(…).withEventing(staffAccessExpiryEventing).withEventing(staffAccessRequestEventing)`, `src/staff-access.module.ts:17`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`StaffAccessApi`)

Peers call these through the token, declared at `../contract/src/staff-access.api.ts:72`; nothing else in this package is public.

#### `overview`

The signed-in operator's agents, whether they hold a passkey, and every recent session.

```typescript
overview(input: StaffAccessOperator): Promise<StaffAccessOverview>;
```

#### `enrolOptions`

Stores an enrolment challenge; refuses `passkey_required` without a passkey.

```typescript
enrolOptions(input: StaffAccessOperator): Promise<PasskeyAssertionOptions>;
```

#### `enrol`

Verifies the passkey over the stored challenge and mints a 90-day requester key, once.

```typescript
enrol(input: StaffAccessOperator & { name: string; assertion: PasskeyAssertionResponse }): Promise<StaffAccessEnrolled>;
```

#### `revokeRequester`

```typescript
revokeRequester(input: StaffAccessOperator & { requesterId: string }): Promise<{ ok: true }>;
```

#### `getApprovalRequest`

Only the requester's owner sees a request; anyone else gets `not_found`.

```typescript
getApprovalRequest(input: StaffAccessOperator & { requestId: string }): Promise<StaffAccessApprovalView>;
```

#### `approvalOptions`

The ceremony over the hash of exactly what the page shows and the operator chose.

```typescript
approvalOptions(input: StaffAccessOperator & StaffAccessApprovalChoice): Promise<PasskeyAssertionOptions>;
```

#### `approve`

```typescript
approve(input: StaffAccessOperator & StaffAccessApprovalChoice & { assertion: PasskeyAssertionResponse }): Promise<StaffAccessApprovalView>;
```

#### `deny`

```typescript
deny(input: StaffAccessOperator & { requestId: string }): Promise<StaffAccessApprovalView>;
```

#### `revokeSession`

```typescript
revokeSession(input: StaffAccessOperator & { requestId: string }): Promise<{ ok: true }>;
```

#### `revokeAll`

The kill switch: every live session, after the typed confirmation.

```typescript
revokeAll(input: StaffAccessOperator & { confirmation: string }): Promise<{ revoked: number; failed: number }>;
```

#### `createRequest`

```typescript
createRequest(input: StaffAccessAgent & { body: StaffAccessRequestBody }): Promise<StaffAccessRequestCreated>;
```

#### `getRequestStatus`

```typescript
getRequestStatus(input: StaffAccessAgent & { requestId: string }): Promise<StaffAccessRequestStatusAnswer>;
```

#### `redeem`

```typescript
redeem(input: StaffAccessAgent & { requestId: string; codeVerifier: string }): Promise<StaffAccessRedeemed>;
```

#### `endSession`

```typescript
endSession(input: StaffAccessAgent & { requestId: string }): Promise<{ ended: true }>;
```

#### `withdrawRequest`

The requester takes back an undecided request; a decided one is `request_not_pending`.

```typescript
withdrawRequest(input: StaffAccessAgent & { requestId: string }): Promise<{ withdrawn: true }>;
```

#### `listFunctions`

The registry, served so the server rather than the CLI build says what exists.

```typescript
listFunctions(input: StaffAccessAgent): Promise<StaffAccessFunctionList>;
```

#### `callFunction`

Runs one function the session's approval named, against the approved organization.

```typescript
callFunction(input: StaffAccessAgent & { name: string; input: unknown; signal?: AbortSignal | undefined }): Promise<StaffAccessFunctionAnswer>;
```

#### `listOrganizations`

```typescript
listOrganizations(input: StaffAccessAgent & { query?: string; limit?: number; cursor?: string }): Promise<StaffAccessOrganizationList>;
```

#### `getOrganizationUsage`

```typescript
getOrganizationUsage(input: StaffAccessAgent & { organization: string }): Promise<StaffAccessUsage>;
```

#### `getQueueSummary`

```typescript
getQueueSummary(input: StaffAccessAgent): Promise<StaffAccessQueueSummary>;
```

#### `copyOrganization`

Copies the allowlisted setup of the source session's organization into the bearer session's organization (module ADR-002). Both approvals are checked and audited before anything runs.

```typescript
copyOrganization(input: StaffAccessAgent & { body: StaffAccessCopyBody }): Promise<StaffAccessCopyReport>;
```

#### `suspendAccount`

Suspends exactly the people the bearer session's passkey signed (ADR-209), ending the session first: one approval runs one batch.

```typescript
suspendAccount(input: StaffAccessAgent & { body: StaffAccessSuspendBody }): Promise<AccountSuspensionBatchResult>;
```

#### `banEmailDomains`

Bans exactly the sign-up email domains the bearer session's passkey signed (ADR-218), ending the session first: one approval runs one ban. No operation unbans for an agent.

```typescript
banEmailDomains(input: StaffAccessAgent & { body: StaffAccessBanDomainBody }): Promise<StaffAccessBanDomainAnswer>;
```

#### `setFeatureFlagRule`

Sets the one feature flag rule the bearer session's passkey signed (ADR-222), ending the session first: one approval runs one write. Existing rules of the flag are kept.

```typescript
setFeatureFlagRule(input: StaffAccessAgent & { body: StaffAccessFeatureFlagRuleBody }): Promise<StaffAccessFeatureFlagRuleAnswer>;
```

#### `changePlusAddressDomains`

Allows (`POST`) or removes (`DELETE`) exactly the domains the bearer session's passkey signed with that change (ADR-221), ending the session first: one approval runs one change.

```typescript
changePlusAddressDomains(input: StaffAccessAgent & { change: PlusAddressChange; body: StaffAccessPlusDomainBody }): Promise<PlusAddressDomainsChanged>;
```

#### `sweepExpiredSessions`

Audits every session whose hour passed with no revoke, once each.

```typescript
sweepExpiredSessions(input: { at: number }): Promise<{ audited: number }>;
```

## REST transport

### `staffAccessRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/staff-access.rest.ts:51` |
| Base URL    | none: each route's path is its address  |
| Addressing  | literal                                 |
| Credential  | staff_access                            |

#### `POST /api/staff-access/requests` · `createStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:57`.

Answers at `/api/staff-access/requests`, `/api/v1/staff-access/requests`.

```typescript
type Body = z.infer<typeof staffAccessRequestBodySchema>; // ../contract/src/staff-access-rest.schemas.ts:329
// Response: staffAccessRequestCreatedSchema, ../contract/src/staff-access-rest.schemas.ts:341
interface Response {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}
```

#### `GET /api/staff-access/requests/:requestId` · `getStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:65`.

Answers at `/api/staff-access/requests/:requestId`, `/api/v1/staff-access/requests/:requestId`.

```typescript
// Params: staffAccessRequestParamsSchema, ../contract/src/staff-access-rest.schemas.ts:349
interface Params {
  requestId: string;
}
// Response: staffAccessRequestStatusAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:361
interface Response {
  requestId: string;
  status: "pending" | "approved" | "denied" | "redeemed" | "expired" | "revoked";
  expiresAt: string;
  accessExpiresAt: string | null;
}
```

#### `POST /api/staff-access/requests/:requestId/redeem` · `redeemStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:73`.

Answers at `/api/staff-access/requests/:requestId/redeem`, `/api/v1/staff-access/requests/:requestId/redeem`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:349
// Body: staffAccessRedeemBodySchema, ../contract/src/staff-access-rest.schemas.ts:371
interface Body {
  codeVerifier: string;
}
type Response = z.infer<typeof staffAccessRedeemedSchema>; // ../contract/src/staff-access-rest.schemas.ts:395
```

#### `POST /api/staff-access/requests/:requestId/end` · `endStaffAccessSession`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:84`.

Answers at `/api/staff-access/requests/:requestId/end`, `/api/v1/staff-access/requests/:requestId/end`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:349
// Body: staffAccessNoBodySchema, ../contract/src/staff-access-rest.schemas.ts:400
interface Body {}
// Response: staffAccessEndedSchema, ../contract/src/staff-access-rest.schemas.ts:403
interface Response {
  ended: true;
}
```

#### `POST /api/staff-access/requests/:requestId/withdraw` · `withdrawStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:93`.

Answers at `/api/staff-access/requests/:requestId/withdraw`, `/api/v1/staff-access/requests/:requestId/withdraw`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:349
type Body = z.infer<typeof staffAccessNoBodySchema>; // ../contract/src/staff-access-rest.schemas.ts:400
// Response: staffAccessWithdrawnSchema, ../contract/src/staff-access-rest.schemas.ts:542
interface Response {
  withdrawn: true;
}
```

#### `GET /api/staff-access/functions` · `listStaffAccessFunctions`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:104`.

Answers at `/api/staff-access/functions`, `/api/v1/staff-access/functions`.

```typescript
type Response = z.infer<typeof staffAccessFunctionListSchema>; // ../contract/src/staff-access-rest.schemas.ts:502
```

#### `POST /api/staff-access/functions/:functionName` · `callStaffAccessFunction`

Authenticated: the bearer is one approved session's ops token; the operation runs only the functions that session's passkey approval named. Declared at `src/transport/staff-access.rest.ts:109`.

Answers at `/api/staff-access/functions/:functionName`, `/api/v1/staff-access/functions/:functionName`.

```typescript
// Params: staffAccessFunctionParamsSchema, ../contract/src/staff-access-rest.schemas.ts:512
interface Params {
  functionName: string;
}
// Body: staffAccessFunctionCallBodySchema, ../contract/src/staff-access-rest.schemas.ts:522
interface Body {
  input?: unknown;
}
// Response: staffAccessFunctionAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:534
interface Response {
  name: string;
  rows: number;
  output: unknown;
}
```

#### `GET /api/staff-access/ops/organizations` · `listStaffAccessOrganizations`

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:120`.

Answers at `/api/staff-access/ops/organizations`, `/api/v1/staff-access/ops/organizations`.

```typescript
// Query: staffAccessOrganizationsQuerySchema, ../contract/src/staff-access-rest.schemas.ts:414
interface Query {
  query?: string;
  limit?: number;
  cursor?: string;
}
// Response: staffAccessOrganizationListSchema, ../contract/src/staff-access-rest.schemas.ts:423
interface Response {
  items: {
    id: string;
    slug: string;
    name: string;
  }[];
  total: number;
  truncated: boolean;
  nextCursor: string | null;
}
```

#### `GET /api/staff-access/ops/organizations/:organization/usage` · `getStaffAccessOrganizationUsage`

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:133`.

Answers at `/api/staff-access/ops/organizations/:organization/usage`, `/api/v1/staff-access/ops/organizations/:organization/usage`.

```typescript
// Params: staffAccessOrganizationParamsSchema, ../contract/src/staff-access-rest.schemas.ts:434
interface Params {
  organization: string;
}
type Response = z.infer<typeof staffAccessUsageSchema>; // ../contract/src/staff-access-rest.schemas.ts:455
```

#### `GET /api/staff-access/ops/queues` · `getStaffAccessQueueSummary`

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:141`.

Answers at `/api/staff-access/ops/queues`, `/api/v1/staff-access/ops/queues`.

```typescript
// Response: staffAccessQueueSummarySchema, ../contract/src/staff-access-rest.schemas.ts:476
interface Response {
  queues: {
    name: string;
    displayName: string;
    pendingGroupCount: number;
    blockedGroupCount: number;
    activeGroupCount: number;
    parkedGroupCount: number;
    totalPendingJobs: number;
    dlqCount: number;
  }[];
}
```

#### `POST /api/staff-access/ops/copies` · `copyStaffAccessOrganization`

Platform permission `opsCopy:create`. Declared at `src/transport/staff-access.rest.ts:146`.

Answers at `/api/staff-access/ops/copies`, `/api/v1/staff-access/ops/copies`.

```typescript
// Body: staffAccessCopyBodySchema, ../contract/src/staff-access-rest.schemas.ts:570
interface Body {
  sourceOpsToken: string;
  projects?: string[];
  dryRun?: boolean;
}
type Response = z.infer<typeof staffAccessCopyReportSchema>; // ../contract/src/staff-access-rest.schemas.ts:618
```

#### `POST /api/staff-access/ops/suspensions` · `suspendStaffAccessAccount`

Platform permission `opsSuspend:create`. Declared at `src/transport/staff-access.rest.ts:156`.

Answers at `/api/staff-access/ops/suspensions`, `/api/v1/staff-access/ops/suspensions`.

```typescript
// Body: staffAccessSuspendBodySchema, ../contract/src/staff-access-rest.schemas.ts:629
interface Body {
  userIds: string[];
}
type Response = z.infer<typeof staffAccessSuspendAnswerSchema>; // ../contract/src/staff-access-rest.schemas.ts:631
```

#### `POST /api/staff-access/ops/banned-email-domains` · `banStaffAccessEmailDomains`

Platform permission `opsBanDomain:create`. Declared at `src/transport/staff-access.rest.ts:166`.

Answers at `/api/staff-access/ops/banned-email-domains`, `/api/v1/staff-access/ops/banned-email-domains`.

```typescript
// Body: staffAccessBanDomainBodySchema, ../contract/src/staff-access-rest.schemas.ts:643
interface Body {
  domains: string[];
}
type Response = z.infer<typeof staffAccessBanDomainAnswerSchema>; // ../contract/src/staff-access-rest.schemas.ts:658
```

#### `POST /api/staff-access/ops/feature-flag-rules` · `setStaffAccessFeatureFlagRule`

Platform permission `opsFeatureFlag:update`. Declared at `src/transport/staff-access.rest.ts:176`.

Answers at `/api/staff-access/ops/feature-flag-rules`, `/api/v1/staff-access/ops/feature-flag-rules`.

```typescript
// Body: staffAccessFeatureFlagRuleBodySchema, ../contract/src/staff-access-rest.schemas.ts:663
interface Body {
  flagKey: string;
  enabled: boolean;
  organizationIds: string[];
}
// Response: staffAccessFeatureFlagRuleAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:678
interface Response {
  flagKey: string;
  enabled: boolean;
  organizationIds: string[];
  rulesBefore: number;
  rulesAfter: number;
}
```

#### `POST /api/staff-access/ops/plus-address-domains` · `allowStaffAccessPlusAddressDomains`

Platform permission `opsPlusDomain:manage`. Declared at `src/transport/staff-access.rest.ts:186`.

Answers at `/api/staff-access/ops/plus-address-domains`, `/api/v1/staff-access/ops/plus-address-domains`.

```typescript
// Body: staffAccessPlusDomainBodySchema, ../contract/src/staff-access-rest.schemas.ts:691
interface Body {
  domains: string[];
}
// Response: staffAccessPlusDomainAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:694
interface Response {
  change: "allow" | "remove";
  changed: string[];
  unchanged: string[];
}
```

#### `DELETE /api/staff-access/ops/plus-address-domains` · `removeStaffAccessPlusAddressDomains`

Platform permission `opsPlusDomain:manage`. Declared at `src/transport/staff-access.rest.ts:198`.

Answers at `/api/staff-access/ops/plus-address-domains`, `/api/v1/staff-access/ops/plus-address-domains`.

```typescript
type Body = z.infer<typeof staffAccessPlusDomainBodySchema>; // ../contract/src/staff-access-rest.schemas.ts:691
type Response = z.infer<typeof staffAccessPlusDomainAnswerSchema>; // ../contract/src/staff-access-rest.schemas.ts:694
```

## tRPC transport

### `staffAccess`

Contract `../contract/src/staff-access.trpc.ts:24`, router `src/transport/staff-access.trpc.ts:14`.

| Procedure                        | Kind     | Gate                             | Input                               | Output                              |
| -------------------------------- | -------- | -------------------------------- | ----------------------------------- | ----------------------------------- |
| `staffAccess.overview`           | query    | Platform permission `ops:manage` | inline                              | `staffAccessOverviewSchema`         |
| `staffAccess.enrolOptions`       | mutation | Platform permission `ops:manage` | inline                              | `staffAccessAssertionOptionsSchema` |
| `staffAccess.enrol`              | mutation | Platform permission `ops:manage` | `staffAccessEnrolInputSchema`       | `staffAccessEnrolledSchema`         |
| `staffAccess.revokeRequester`    | mutation | Platform permission `ops:manage` | `staffAccessRequesterIdInputSchema` | `staffAccessOkSchema`               |
| `staffAccess.getApprovalRequest` | query    | Platform permission `ops:manage` | `staffAccessRequestIdInputSchema`   | `staffAccessApprovalViewSchema`     |
| `staffAccess.approvalOptions`    | mutation | Platform permission `ops:manage` | `staffAccessApprovalChoiceSchema`   | `staffAccessAssertionOptionsSchema` |
| `staffAccess.approve`            | mutation | Platform permission `ops:manage` | `staffAccessApproveInputSchema`     | `staffAccessApprovalViewSchema`     |
| `staffAccess.deny`               | mutation | Platform permission `ops:manage` | `staffAccessRequestIdInputSchema`   | `staffAccessApprovalViewSchema`     |
| `staffAccess.revokeSession`      | mutation | Platform permission `ops:manage` | `staffAccessRequestIdInputSchema`   | `staffAccessOkSchema`               |
| `staffAccess.revokeAll`          | mutation | Platform permission `ops:manage` | `staffAccessRevokeAllInputSchema`   | `staffAccessRevokedCountSchema`     |

```typescript
// staffAccess.overview
// Input: inline, ../contract/src/staff-access.trpc.ts:26
type Input = unknown;
type Output = z.infer<typeof staffAccessOverviewSchema>; // ../contract/src/staff-access.ts:190

// staffAccess.enrolOptions
// Input: inline, ../contract/src/staff-access.trpc.ts:30
type Input = unknown;
// Output: staffAccessAssertionOptionsSchema, ../contract/src/staff-access.ts:193
interface Output {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: "required";
  allowCredentials: {
    id: string;
    type: "public-key";
    transports?: string[];
  }[];
}

// staffAccess.enrol
type Input = z.infer<typeof staffAccessEnrolInputSchema>; // ../contract/src/staff-access.ts:203
// Output: staffAccessEnrolledSchema, ../contract/src/staff-access.ts:215
interface Output {
  requesterKey: string;
  requester: {
    id: string;
    name: string;
    createdAt: string;
    expiresAt: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
  };
}

// staffAccess.revokeRequester
// Input: staffAccessRequesterIdInputSchema, ../contract/src/staff-access.ts:223
interface Input {
  requesterId: string;
}
// Output: staffAccessOkSchema, ../contract/src/staff-access.ts:275
interface Output {
  ok: true;
}

// staffAccess.getApprovalRequest
// Input: staffAccessRequestIdInputSchema, ../contract/src/staff-access.ts:229
interface Input {
  requestId: string;
}
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:175

// staffAccess.approvalOptions
// Input: staffAccessApprovalChoiceSchema, ../contract/src/staff-access.ts:243
interface Input {
  requestId: string;
  spendApproved: boolean;
  typedOrganizationName?: string;
  typedAccountEmail?: string;
}
type Output = z.infer<typeof staffAccessAssertionOptionsSchema>; // ../contract/src/staff-access.ts:193

// staffAccess.approve
type Input = z.infer<typeof staffAccessApproveInputSchema>; // ../contract/src/staff-access.ts:254
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:175

// staffAccess.deny
type Input = z.infer<typeof staffAccessRequestIdInputSchema>; // ../contract/src/staff-access.ts:229
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:175

// staffAccess.revokeSession
type Input = z.infer<typeof staffAccessRequestIdInputSchema>; // ../contract/src/staff-access.ts:229
type Output = z.infer<typeof staffAccessOkSchema>; // ../contract/src/staff-access.ts:275

// staffAccess.revokeAll
// Input: staffAccessRevokeAllInputSchema, ../contract/src/staff-access.ts:262
interface Input {
  confirmation: string;
}
// Output: staffAccessRevokedCountSchema, ../contract/src/staff-access.ts:272
interface Output {
  revoked: number;
  failed: number;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `staff_access_expiry` (aggregate `global`)

Declared at `src/eventing/staff-access-expiry.pipeline.ts:31`.

| Kind            | Name                | Handles                                                                   | Declared at                                       |
| --------------- | ------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| process manager | `staffAccessExpiry` | every 1 min (`STAFF_ACCESS_EXPIRY_INTERVAL_MS`); intents `sweep` (outbox) | `src/eventing/staff-access-expiry.pipeline.ts:36` |

### Pipeline `staff_access_request` (aggregate `staff_access_request`)

Declared at `src/eventing/staff-access-request.pipeline.ts:29`. Events: `staffAccessRequestChangedEventSchema`.

| Kind    | Name                   | Handles | Declared at                                        |
| ------- | ---------------------- | ------- | -------------------------------------------------- |
| command | `recordRequestChanged` | –       | `src/eventing/staff-access-request.pipeline.ts:34` |

## Configuration

| Kind   | Leaf                      | Environment variable        | Declared at                                 |
| ------ | ------------------------- | --------------------------- | ------------------------------------------- |
| config | `publicBaseUrl`           | `BASE_HOST`                 | `../contract/src/staff-access.config.ts:25` |
| config | `prometheusQueryEndpoint` | `PROMETHEUS_QUERY_ENDPOINT` | `../contract/src/staff-access.config.ts:27` |
| config | `tempoQueryEndpoint`      | `TEMPO_QUERY_ENDPOINT`      | `../contract/src/staff-access.config.ts:29` |
| config | `logReaderEndpoint`       | `LOG_READER_ENDPOINT`       | `../contract/src/staff-access.config.ts:31` |
| config | `logReaderTokenFile`      | `LOG_READER_TOKEN_FILE`     | `../contract/src/staff-access.config.ts:33` |

<!-- readme:generated:end -->
