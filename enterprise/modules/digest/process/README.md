# @langwatch/enterprise-digest-process

The server half of [digest](../README.md). Weekly digest emails: folds the week's usage, picks each person's rows and sends one feed email.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("digest").withRepositories(digestRepositories).withChannels(digestChannels).withApi(DigestModule).withTransports(digestTrpcTransport, digestUnsubscribeRest, digestOpsRest).provideMiddlewareBindings(…).provideMiddlewareContext(…).withEventing(digestEventing).withEventing(digestSendEventing)`, `src/digest.module.ts:16`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`DigestApi`)

The weekly digest, sent to the members of each organization its release flag is on for (ADR-006). The operator controls admit Cloud admin staff through `OpsApi.admitCloudAdmin`, so they answer not_found where cloud ops is off (§3.5); the token operations serve the public unsubscribe address, whose signed token is the authorization.

Peers call these through the token, declared at `../contract/src/digest.api.ts:23`; nothing else in this package is public.

#### `sendTest`

Mails the member's week to the operator alone; no send is recorded.

```typescript
sendTest(input: DigestSendTestInput & Operated): Promise<void>;
```

#### `sendMyTests`

Mails the operator, as a test, their own week in every organization they are an active member of; an organization with nothing to send is skipped and reported, not refused.

```typescript
sendMyTests(input: Operated): Promise<DigestMyTests>;
```

#### `sendTestFor`

Mails the operator, or with `deliverTo: "person"` the person at their own address, as tests, the person's week in each organization they are an active member of: what they would get, every row with data ("every-row") or the simple stats email ("stats"), skipped where it has none. An address no account has is refused with `digest_person_not_found`.

```typescript
sendTestFor(input: DigestSendTestForInput & Operated): Promise<DigestTestsFor>;
```

#### `sendOwnerTests`

Mails the configured owner their own tests, as `sendMyTests` does, for the agent endpoint (ADR-005). No recipient is named: no owner, or no account with its address, refuses with `digest_owner_unavailable`; past five calls an hour, `digest_owner_tests_rate_limited`.

```typescript
sendOwnerTests(): Promise<DigestMyTests>;
```

#### `sendMemberTests`

Mails one active member of the organization, at their own address, test digests of their week there, one per template, for a staff session (ADR-202 `digest.send_test`). Anyone who is not an active member, or no account, is refused with `digest_member_not_found`; past five calls an hour per organization, `digest_member_tests_rate_limited`. No send is recorded.

```typescript
sendMemberTests(input: DigestMemberTestsInput): Promise<DigestMemberTests>;
```

#### `getPreference`

The signed-in person's own choice; the caller names themselves, never anyone else.

```typescript
getPreference(input: Readonly<{ userId: string }>): Promise<DigestPreference>;
```

#### `setPreference`

Opts the signed-in person in or out of every organization's digest at once. Staff impersonating them (`impersonatorId`) are refused with `digest_impersonation_refused`.

```typescript
setPreference(input: Readonly<{ userId: string; impersonatorId?: string | undefined } & DigestPreference>): Promise<DigestPreference>;
```

#### `isSubscribed`

Whether the person the token names still receives the digest. Each of the three token operations counts one attempt per caller before anything is read, and refuses past the limit with `digest_unsubscribe_rate_limited`.

```typescript
isSubscribed(input: DigestTokenCall): Promise<boolean>;
```

#### `unsubscribe`

Opts the person out and records the send the link came from; asking twice changes nothing.

```typescript
unsubscribe(input: DigestTokenCall): Promise<void>;
```

#### `resubscribe`

Opts the person back in, from the same link.

```typescript
resubscribe(input: DigestTokenCall): Promise<void>;
```

## REST transport

### `digestOpsRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/digest-ops.rest.ts:19`  |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | project                                |

#### `POST /api/digest/owner-tests` · `sendDigestOwnerTests`

Mail the deployment's owner their own weekly digest tests

Authenticated: the caller is the deployment's operator, not a tenant: the ops operator key is the whole gate, and the only recipient is the owner config names, so no RBAC grain applies. Credential `internal_secret`. Hidden from the OpenAPI document. Declared at `src/transport/digest-ops.rest.ts:24`.

Answers at `/api/digest/owner-tests`.

```typescript
// Body: digestNoInputSchema, ../contract/src/digest.ts:25
type Body = Record<string, unknown>;
type Response = z.infer<typeof digestMyTestsSchema>; // ../contract/src/digest.ts:88
```

### `digestUnsubscribeRest`

|             |                                               |
| ----------- | --------------------------------------------- |
| Declared at | `src/transport/digest-unsubscribe.rest.ts:45` |
| Base URL    | none: each route's path is its address        |
| Addressing  | literal                                       |
| Credential  | project                                       |

#### `GET /api/digest/unsubscribe` · `readDigestSubscription`

The weekly digest's unsubscribe page

Public: RFC 8058 one-click unsubscribe from the weekly digest: the email arrives where no session exists, and the HMAC token naming one person is the whole authorization. Hidden from the OpenAPI document. Declared at `src/transport/digest-unsubscribe.rest.ts:51`.

Answers at `/api/digest/unsubscribe`.

```typescript
// Query: digestTokenQuerySchema, ../contract/src/digest.ts:130
interface Query {
  token: string;
}
// Response: inline, src/transport/digest-unsubscribe.rest.ts:54
type Response = unknown;
```

#### `POST /api/digest/unsubscribe` · `unsubscribeFromDigest`

RFC 8058 one-click unsubscribe from the weekly digest

Public: RFC 8058 one-click unsubscribe from the weekly digest: the email arrives where no session exists, and the HMAC token naming one person is the whole authorization. Hidden from the OpenAPI document. Declared at `src/transport/digest-unsubscribe.rest.ts:70`.

Answers at `/api/digest/unsubscribe`.

```typescript
type Query = z.infer<typeof digestTokenQuerySchema>; // ../contract/src/digest.ts:130
// Response: inline, src/transport/digest-unsubscribe.rest.ts:76
type Response = unknown;
```

#### `POST /api/digest/resubscribe` · `resubscribeToDigest`

Resubscribe to the weekly digest from its unsubscribe page

Public: RFC 8058 one-click unsubscribe from the weekly digest: the email arrives where no session exists, and the HMAC token naming one person is the whole authorization. Hidden from the OpenAPI document. Declared at `src/transport/digest-unsubscribe.rest.ts:88`.

Answers at `/api/digest/resubscribe`.

```typescript
type Query = z.infer<typeof digestTokenQuerySchema>; // ../contract/src/digest.ts:130
// Response: inline, src/transport/digest-unsubscribe.rest.ts:94
type Response = unknown;
```

## tRPC transport

### `digest`

Contract `../contract/src/digest.trpc.ts:18`, router `src/transport/digest.trpc.ts:24`.

| Procedure                | Kind     | Gate                                                                                  | Input                          | Output                     |
| ------------------------ | -------- | ------------------------------------------------------------------------------------- | ------------------------------ | -------------------------- |
| `digest.sendTest`        | mutation | Platform permission `ops:manage`                                                      | `digestSendTestInputSchema`    | `digestAcknowledgedSchema` |
| `digest.sendMyTests`     | mutation | Platform permission `ops:manage`                                                      | `digestNoInputSchema`          | `digestMyTestsSchema`      |
| `digest.sendTestFor`     | mutation | Platform permission `ops:manage`                                                      | `digestSendTestForInputSchema` | `digestTestsForSchema`     |
| `digest.getMyPreference` | query    | No permission: operates on the session user's own opt-out, so no tenant scope applies | `digestNoInputSchema`          | `digestPreferenceSchema`   |
| `digest.setMyPreference` | mutation | No permission: operates on the session user's own opt-out, so no tenant scope applies | `digestPreferenceSchema`       | `digestPreferenceSchema`   |

```typescript
// digest.sendTest
// Input: digestSendTestInputSchema, ../contract/src/digest.ts:42
interface Input {
  organizationId: string;
  userId: string;
}
// Output: digestAcknowledgedSchema, ../contract/src/digest.ts:125
interface Output {
  ok: true;
}

// digest.sendMyTests
type Input = z.infer<typeof digestNoInputSchema>; // ../contract/src/digest.ts:25
type Output = z.infer<typeof digestMyTestsSchema>; // ../contract/src/digest.ts:88

// digest.sendTestFor
// Input: digestSendTestForInputSchema, ../contract/src/digest.ts:108
interface Input {
  email: string;
  template: "auto" | "every-row" | "stats";
  deliverTo?: "me" | "person";
}
type Output = z.infer<typeof digestTestsForSchema>; // ../contract/src/digest.ts:117

// digest.getMyPreference
type Input = z.infer<typeof digestNoInputSchema>; // ../contract/src/digest.ts:25
// Output: digestPreferenceSchema, ../contract/src/digest.ts:30
interface Output {
  subscribed: boolean;
}

// digest.setMyPreference
type Input = z.infer<typeof digestPreferenceSchema>; // ../contract/src/digest.ts:30
type Output = z.infer<typeof digestPreferenceSchema>; // ../contract/src/digest.ts:30
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `digest_send` (aggregate `digest_send`)

Declared at `src/eventing/digest-send.pipeline.ts:80`. Events: `DigestSendRequestedEventSchema`, `DigestOrganizationPlanRequestedEventSchema`.

| Kind            | Name                      | Handles                                                                             | Declared at                                |
| --------------- | ------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------ |
| command         | `requestSend`             | –                                                                                   | `src/eventing/digest-send.pipeline.ts:89`  |
| command         | `requestOrganizationPlan` | –                                                                                   | `src/eventing/digest-send.pipeline.ts:90`  |
| process manager | `digestWeeklyPlan`        | every 1 h (`DIGEST_PLAN_INTERVAL_MS = 60 * 60 * 1000`); intents `planWeek` (outbox) | `src/eventing/digest-send.pipeline.ts:91`  |
| process manager | `digestOrganizationPlan`  | intents `planOrganization` (outbox)                                                 | `src/eventing/digest-send.pipeline.ts:103` |
| process manager | `digestMemberSend`        | intents `sendDigest` (outbox)                                                       | `src/eventing/digest-send.pipeline.ts:117` |
| retention       | –                         | –                                                                                   | `src/eventing/digest-send.pipeline.ts:85`  |

### Pipeline `digest` (aggregate `digest_week`)

Declared at `src/eventing/digest.pipeline.ts:74`. Events: `projectActivityRecordedEventSchema`, `userActivityRecordedEventSchema`.

| Kind                | Name                                                    | Handles                                                                                                                | Declared at                           |
| ------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| command             | `recordProjectActivity`                                 | –                                                                                                                      | `src/eventing/digest.pipeline.ts:114` |
| command             | `recordUserActivity`                                    | –                                                                                                                      | `src/eventing/digest.pipeline.ts:115` |
| peer subscriber     | `evaluationReported`                                    | `lw.evaluation.reported` from [evaluation](../../../../modules/evaluation/README.md)                                   | `src/eventing/digest.pipeline.ts:82`  |
| peer subscriber     | `evaluationCompleted`                                   | `lw.evaluation.lifecycle_completed` from [evaluation](../../../../modules/evaluation/README.md)                        | `src/eventing/digest.pipeline.ts:86`  |
| peer subscriber     | `scenarioRunFinished`                                   | `lw.simulation_run.finished` from [scenario](../../../../modules/scenario/README.md)                                   | `src/eventing/digest.pipeline.ts:92`  |
| peer subscriber     | `codingAgentSpanFacts`                                  | `lw.obs.coding_agent_session.span_facts_contributed` from [coding-agent](../../../../modules/coding-agent/README.md)   | `src/eventing/digest.pipeline.ts:98`  |
| peer subscriber     | `codingAgentMetricFacts`                                | `lw.obs.coding_agent_session.metric_facts_contributed` from [coding-agent](../../../../modules/coding-agent/README.md) | `src/eventing/digest.pipeline.ts:103` |
| peer subscriber     | `userErased`                                            | `lw.user.erased` from [user](../../../../modules/user/README.md)                                                       | `src/eventing/digest.pipeline.ts:109` |
| retention           | `≈ deps.retention`                                      | –                                                                                                                      | `src/eventing/digest.pipeline.ts:79`  |
| Postgres projection | `≈ projectWeekProjection({ store: deps.projectWeeks })` | –                                                                                                                      | `src/eventing/digest.pipeline.ts:80`  |
| Postgres projection | `≈ userWeekProjection({ store: deps.userWeeks })`       | –                                                                                                                      | `src/eventing/digest.pipeline.ts:81`  |

## Configuration

| Kind   | Leaf            | Environment variable    | Declared at                           |
| ------ | --------------- | ----------------------- | ------------------------------------- |
| secret | `unsubscribe`   | `NEXTAUTH_SECRET`       | `src/app/digest.app.ts:84`            |
| config | `publicBaseUrl` | `BASE_HOST`             | `../contract/src/digest.config.ts:12` |
| config | `opsApiKey`     | `LANGWATCH_OPS_API_KEY` | `../contract/src/digest.config.ts:13` |
| config | `ownerEmail`    | `DIGEST_OWNER_EMAIL`    | `../contract/src/digest.config.ts:14` |

<!-- readme:generated:end -->
