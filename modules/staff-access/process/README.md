# @langwatch/staff-access-process

The server half of [staff-access](../README.md). It enrols an operator's coding agent with a passkey, takes its access requests, verifies the passkey approval over a hash of what the approval page shows, redeems an approved request once into a one-hour key pinned to one address, and writes a trail row before every request that key makes. See [ADR-202](../../../dev/docs/adr/202-ops-agent-access.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("staff-access").withRepositories(staffAccessRepositories).withChannels(staffAccessChannels).withApi(StaffAccessModule).withTransports(staffAccessRest, staffAccessTrpcTransport).provideMiddlewareBindings(…).withEventing(staffAccessExpiryEventing).withEventing(staffAccessRequestEventing)`, `src/staff-access.module.ts:17`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`StaffAccessApi`)

Peers call these through the token, declared at `../contract/src/staff-access.api.ts:65`; nothing else in this package is public.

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
callFunction(input: StaffAccessAgent & { name: string; input: unknown }): Promise<StaffAccessFunctionAnswer>;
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

#### `sweepExpiredSessions`

Audits every session whose hour passed with no revoke, once each.

```typescript
sweepExpiredSessions(input: { at: number }): Promise<{ audited: number }>;
```

## REST transport

### `staffAccessRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/staff-access.rest.ts:47` |
| Base URL    | none: each route's path is its address  |
| Addressing  | literal                                 |
| Credential  | staff_access                            |

#### `POST /api/staff-access/requests` · `createStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:53`.

Answers at `/api/staff-access/requests`, `/api/v1/staff-access/requests`.

```typescript
type Body = z.infer<typeof staffAccessRequestBodySchema>; // ../contract/src/staff-access-rest.schemas.ts:224
// Response: staffAccessRequestCreatedSchema, ../contract/src/staff-access-rest.schemas.ts:236
interface Response {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}
```

#### `GET /api/staff-access/requests/:requestId` · `getStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:61`.

Answers at `/api/staff-access/requests/:requestId`, `/api/v1/staff-access/requests/:requestId`.

```typescript
// Params: staffAccessRequestParamsSchema, ../contract/src/staff-access-rest.schemas.ts:244
interface Params {
  requestId: string;
}
// Response: staffAccessRequestStatusAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:256
interface Response {
  requestId: string;
  status: "pending" | "approved" | "denied" | "redeemed" | "expired" | "revoked";
  expiresAt: string;
  accessExpiresAt: string | null;
}
```

#### `POST /api/staff-access/requests/:requestId/redeem` · `redeemStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:69`.

Answers at `/api/staff-access/requests/:requestId/redeem`, `/api/v1/staff-access/requests/:requestId/redeem`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:244
// Body: staffAccessRedeemBodySchema, ../contract/src/staff-access-rest.schemas.ts:266
interface Body {
  codeVerifier: string;
}
type Response = z.infer<typeof staffAccessRedeemedSchema>; // ../contract/src/staff-access-rest.schemas.ts:290
```

#### `POST /api/staff-access/requests/:requestId/end` · `endStaffAccessSession`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:80`.

Answers at `/api/staff-access/requests/:requestId/end`, `/api/v1/staff-access/requests/:requestId/end`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:244
// Body: staffAccessNoBodySchema, ../contract/src/staff-access-rest.schemas.ts:295
interface Body {}
// Response: staffAccessEndedSchema, ../contract/src/staff-access-rest.schemas.ts:298
interface Response {
  ended: true;
}
```

#### `POST /api/staff-access/requests/:requestId/withdraw` · `withdrawStaffAccessRequest`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:89`.

Answers at `/api/staff-access/requests/:requestId/withdraw`, `/api/v1/staff-access/requests/:requestId/withdraw`.

```typescript
type Params = z.infer<typeof staffAccessRequestParamsSchema>; // ../contract/src/staff-access-rest.schemas.ts:244
type Body = z.infer<typeof staffAccessNoBodySchema>; // ../contract/src/staff-access-rest.schemas.ts:295
// Response: staffAccessWithdrawnSchema, ../contract/src/staff-access-rest.schemas.ts:437
interface Response {
  withdrawn: true;
}
```

#### `GET /api/staff-access/functions` · `listStaffAccessFunctions`

Authenticated: the bearer is an operator's enrolled agent or one approved session; each operation answers only that agent's own requests. Declared at `src/transport/staff-access.rest.ts:100`.

Answers at `/api/staff-access/functions`, `/api/v1/staff-access/functions`.

```typescript
type Response = z.infer<typeof staffAccessFunctionListSchema>; // ../contract/src/staff-access-rest.schemas.ts:397
```

#### `POST /api/staff-access/functions/:functionName` · `callStaffAccessFunction`

Authenticated: the bearer is one approved session's ops token; the operation runs only the functions that session's passkey approval named. Declared at `src/transport/staff-access.rest.ts:105`.

Answers at `/api/staff-access/functions/:functionName`, `/api/v1/staff-access/functions/:functionName`.

```typescript
// Params: staffAccessFunctionParamsSchema, ../contract/src/staff-access-rest.schemas.ts:407
interface Params {
  functionName: string;
}
// Body: staffAccessFunctionCallBodySchema, ../contract/src/staff-access-rest.schemas.ts:417
interface Body {
  input?: unknown;
}
// Response: staffAccessFunctionAnswerSchema, ../contract/src/staff-access-rest.schemas.ts:429
interface Response {
  name: string;
  rows: number;
  output: unknown;
}
```

#### `GET /api/staff-access/ops/organizations` · `listStaffAccessOrganizations`

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:116`.

Answers at `/api/staff-access/ops/organizations`, `/api/v1/staff-access/ops/organizations`.

```typescript
// Query: staffAccessOrganizationsQuerySchema, ../contract/src/staff-access-rest.schemas.ts:309
interface Query {
  query?: string;
  limit?: number;
  cursor?: string;
}
// Response: staffAccessOrganizationListSchema, ../contract/src/staff-access-rest.schemas.ts:318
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

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:129`.

Answers at `/api/staff-access/ops/organizations/:organization/usage`, `/api/v1/staff-access/ops/organizations/:organization/usage`.

```typescript
// Params: staffAccessOrganizationParamsSchema, ../contract/src/staff-access-rest.schemas.ts:329
interface Params {
  organization: string;
}
type Response = z.infer<typeof staffAccessUsageSchema>; // ../contract/src/staff-access-rest.schemas.ts:350
```

#### `GET /api/staff-access/ops/queues` · `getStaffAccessQueueSummary`

Platform permission `opsRead:view`. Declared at `src/transport/staff-access.rest.ts:137`.

Answers at `/api/staff-access/ops/queues`, `/api/v1/staff-access/ops/queues`.

```typescript
// Response: staffAccessQueueSummarySchema, ../contract/src/staff-access-rest.schemas.ts:371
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

Platform permission `opsCopy:create`. Declared at `src/transport/staff-access.rest.ts:142`.

Answers at `/api/staff-access/ops/copies`, `/api/v1/staff-access/ops/copies`.

```typescript
// Body: staffAccessCopyBodySchema, ../contract/src/staff-access-rest.schemas.ts:465
interface Body {
  sourceOpsToken: string;
  projects?: string[];
  dryRun?: boolean;
}
type Response = z.infer<typeof staffAccessCopyReportSchema>; // ../contract/src/staff-access-rest.schemas.ts:510
```

#### `POST /api/staff-access/ops/suspensions` · `suspendStaffAccessAccount`

Platform permission `opsSuspend:create`. Declared at `src/transport/staff-access.rest.ts:152`.

Answers at `/api/staff-access/ops/suspensions`, `/api/v1/staff-access/ops/suspensions`.

```typescript
// Body: staffAccessSuspendBodySchema, ../contract/src/staff-access-rest.schemas.ts:521
interface Body {
  userIds: string[];
}
type Response = z.infer<typeof staffAccessSuspendAnswerSchema>; // ../contract/src/staff-access-rest.schemas.ts:523
```

#### `POST /api/staff-access/ops/banned-email-domains` · `banStaffAccessEmailDomains`

Platform permission `opsBanDomain:create`. Declared at `src/transport/staff-access.rest.ts:162`.

Answers at `/api/staff-access/ops/banned-email-domains`, `/api/v1/staff-access/ops/banned-email-domains`.

```typescript
// Body: staffAccessBanDomainBodySchema, ../contract/src/staff-access-rest.schemas.ts:535
interface Body {
  domains: string[];
}
type Response = z.infer<typeof staffAccessBanDomainAnswerSchema>; // ../contract/src/staff-access-rest.schemas.ts:550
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
type Output = z.infer<typeof staffAccessOverviewSchema>; // ../contract/src/staff-access.ts:166

// staffAccess.enrolOptions
// Input: inline, ../contract/src/staff-access.trpc.ts:30
type Input = unknown;
// Output: staffAccessAssertionOptionsSchema, ../contract/src/staff-access.ts:169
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
type Input = z.infer<typeof staffAccessEnrolInputSchema>; // ../contract/src/staff-access.ts:179
// Output: staffAccessEnrolledSchema, ../contract/src/staff-access.ts:191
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
// Input: staffAccessRequesterIdInputSchema, ../contract/src/staff-access.ts:199
interface Input {
  requesterId: string;
}
// Output: staffAccessOkSchema, ../contract/src/staff-access.ts:251
interface Output {
  ok: true;
}

// staffAccess.getApprovalRequest
// Input: staffAccessRequestIdInputSchema, ../contract/src/staff-access.ts:205
interface Input {
  requestId: string;
}
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:151

// staffAccess.approvalOptions
// Input: staffAccessApprovalChoiceSchema, ../contract/src/staff-access.ts:219
interface Input {
  requestId: string;
  spendApproved: boolean;
  typedOrganizationName?: string;
  typedAccountEmail?: string;
}
type Output = z.infer<typeof staffAccessAssertionOptionsSchema>; // ../contract/src/staff-access.ts:169

// staffAccess.approve
type Input = z.infer<typeof staffAccessApproveInputSchema>; // ../contract/src/staff-access.ts:230
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:151

// staffAccess.deny
type Input = z.infer<typeof staffAccessRequestIdInputSchema>; // ../contract/src/staff-access.ts:205
type Output = z.infer<typeof staffAccessApprovalViewSchema>; // ../contract/src/staff-access.ts:151

// staffAccess.revokeSession
type Input = z.infer<typeof staffAccessRequestIdInputSchema>; // ../contract/src/staff-access.ts:205
type Output = z.infer<typeof staffAccessOkSchema>; // ../contract/src/staff-access.ts:251

// staffAccess.revokeAll
// Input: staffAccessRevokeAllInputSchema, ../contract/src/staff-access.ts:238
interface Input {
  confirmation: string;
}
// Output: staffAccessRevokedCountSchema, ../contract/src/staff-access.ts:248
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
| config | `publicBaseUrl`           | `BASE_HOST`                 | `../contract/src/staff-access.config.ts:19` |
| config | `prometheusQueryEndpoint` | `PROMETHEUS_QUERY_ENDPOINT` | `../contract/src/staff-access.config.ts:21` |

<!-- readme:generated:end -->
