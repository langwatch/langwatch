# @langwatch/webhook-process

The server half of [webhook](../README.md). Webhook endpoints: creating and managing them, signing secrets, and delivering events to them with a delivery log and health per endpoint.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("webhook").withRepositories(webhookRepositories).withChannels(webhookChannels).withApi(WebhookModule).withTransports(webhookEndpointTrpcTransport, webhookRest, webhookSpendReplayRest).withEventing(webhookDeliveryEventing).withEventing(webhookTraceErasureEventing).withTasks(…)`, `src/webhook.module.ts:19`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`WebhookApi`)

Peers call these through the token, declared at `../contract/src/webhook.api.ts:30`; nothing else in this package is public.

#### `create`

```typescript
create(input: CreateWebhookEndpointCommand): Promise<{ endpoint: WebhookEndpointView; secret: string }>;
```

#### `getAll`

```typescript
getAll(input: { organizationId: string }): Promise<WebhookEndpointView[]>;
```

#### `getById`

```typescript
getById(input: { organizationId: string; endpointId: string }): Promise<WebhookEndpointView>;
```

#### `update`

```typescript
update(input: UpdateWebhookEndpointCommand): Promise<WebhookEndpointView>;
```

#### `applyEndpointChanges`

Updates whatever fields were named, then moves the status when one was asked for.

```typescript
applyEndpointChanges(input: ApplyWebhookEndpointChangesCommand): Promise<WebhookEndpointView>;
```

#### `rollSecret`

```typescript
rollSecret(input: { organizationId: string; endpointId: string; }): Promise<{ endpoint: WebhookEndpointView; secret: string }>;
```

#### `enable`

```typescript
enable(input: { organizationId: string; endpointId: string }): Promise<WebhookEndpointView>;
```

#### `disable`

```typescript
disable(input: { organizationId: string; endpointId: string }): Promise<WebhookEndpointView>;
```

#### `archive`

```typescript
archive(input: { organizationId: string; endpointId: string }): Promise<void>;
```

#### `findDeliverable`

```typescript
findDeliverable(input: { organizationId: string; endpointId: string; }): Promise<WebhookEndpointView | null>;
```

#### `getDeliveries`

One endpoint's delivery log, newest first, one page at a time.

```typescript
getDeliveries(input: { organizationId: string; endpointId: string; limit?: number; cursor?: WebhookDeliveryPosition; }): Promise<WebhookDeliveryLog>;
```

#### `getHealth`

```typescript
getHealth(input: { organizationId: string; endpointId: string }): Promise<WebhookEndpointHealth>;
```

#### `testFire`

Sends a signed test event through the exact hop a real delivery dispatches through, and records the attempt in the endpoint's delivery log.

```typescript
testFire(input: { organizationId: string; endpointId: string }): Promise<WebhookTestFireResult>;
```

#### `getEmittedEvents`

```typescript
getEmittedEvents(input: ListWebhookEventsQuery): Promise<ListWebhookEventsResult>;
```

#### `getEmittedEventById`

Throws `WebhookEventNotFoundError` when the log cannot answer for the id.

```typescript
getEmittedEventById(input: { organizationId: string; id: string }): Promise<WebhookEnvelope>;
```

#### `assertEndpointsEntitled`

```typescript
assertEndpointsEntitled(organizationId: string): Promise<void>;
```

#### `appendReplayToEndpointStream`

Re-delivers one already-emitted envelope through the endpoint's normal delivery path.

```typescript
appendReplayToEndpointStream(input: { organizationId: string; endpoint: { id: string; enabledEvents: readonly string[] }; envelope: WebhookEnvelope; replayId: string; }): Promise<void>;
```

#### `requestGatewayEventDelivery`

Queues one committed gateway event (spend or governance) for delivery; a repeat is dropped.

```typescript
requestGatewayEventDelivery(input: WebhookGatewayEventDeliveryRequest): Promise<void>;
```

#### `requestDelivery`

Queues one message for one endpoint and answers its delivery id at once (ADR-167). Call it from an outbox intent only; an unknown or archived endpoint throws, an inactive one skips.

```typescript
requestDelivery(input: WebhookDeliveryRequest): Promise<WebhookDeliveryRequestResult>;
```

#### `sendRequest`

Sends one attempt and logs it; throws a classified `DispatchError` for the outbox.

```typescript
sendRequest(input: WebhookSendRequest): Promise<WebhookSendRequestResult>;
```

#### `findDeliveriesBySource`

One source's recorded {@link sendRequest} attempts, newest first.

```typescript
findDeliveriesBySource(input: { projectId: string; source: WebhookRequestSource; limit: number; }): Promise<WebhookRequestDelivery[]>;
```

## REST transport

### `webhookSpendReplayRest`

|             |                                                 |
| ----------- | ----------------------------------------------- |
| Declared at | `src/transport/webhook-spend-replay.rest.ts:40` |
| Base URL    | none: each route's path is its address          |
| Addressing  | literal                                         |
| Credential  | organization                                    |

#### `POST /api/gateway/v1/spend-events/replay` · `replayGatewaySpendEvents`

Replay spend events to an endpoint

Permission `gatewaySpend:manage`. Entitlement `webhook_endpoints`. Declared at `src/transport/webhook-spend-replay.rest.ts:48`.

Answers at `/api/gateway/v1/spend-events/replay`.

```typescript
// Body: webhookSpendReplayBodySchema, ../contract/src/webhook-spend-replay.schemas.ts:31
interface Body {
  from: number;
  to: number;
  endpoint_id: string;
}
// Response: webhookSpendReplayResponseSchema, ../contract/src/webhook-spend-replay.schemas.ts:48
interface Response {
  data: {
    endpoint_id: string;
    replay_id: string;
    replayed: number;
    window: {
      from: string;
      to: string;
    };
  };
}
```

### `webhookRest`

|             |                                     |
| ----------- | ----------------------------------- |
| Declared at | `src/transport/webhook.rest.ts:142` |
| Base URL    | `/api/webhooks/v1`                  |
| Addressing  | v1-in-path                          |
| Credential  | organization                        |

#### `POST /endpoints` · `postApiWebhooksV1Endpoints`

Create a webhook endpoint

Permission `webhookEndpoints:manage`. Declared at `src/transport/webhook.rest.ts:151`.

Answers at `/api/webhooks/v1/endpoints`.

```typescript
type Body = z.infer<typeof createEndpointSchema>; // ../contract/src/webhook-rest.schemas.ts:265
type Response = z.infer<typeof endpointWithSecretResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:168
```

#### `GET /endpoints` · `getApiWebhooksV1Endpoints`

List webhook endpoints

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:184`.

Answers at `/api/webhooks/v1/endpoints`.

```typescript
type Response = z.infer<typeof endpointListResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:126
```

#### `GET /endpoints/:id` · `getApiWebhooksV1EndpointsById`

Get a webhook endpoint

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:199`.

Answers at `/api/webhooks/v1/endpoints/:id`.

```typescript
// Params: endpointIdParams, src/transport/webhook.rest.ts:34
interface Params {
  id: string;
}
type Response = z.infer<typeof endpointResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:161
```

#### `PATCH /endpoints/:id` · `patchApiWebhooksV1EndpointsById`

Update a webhook endpoint

Permission `webhookEndpoints:manage`. Declared at `src/transport/webhook.rest.ts:215`.

Answers at `/api/webhooks/v1/endpoints/:id`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
type Body = z.infer<typeof updateEndpointSchema>; // ../contract/src/webhook-rest.schemas.ts:280
type Response = z.infer<typeof endpointResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:161
```

#### `DELETE /endpoints/:id` · `deleteApiWebhooksV1EndpointsById`

Archive a webhook endpoint

Permission `webhookEndpoints:manage`. Declared at `src/transport/webhook.rest.ts:249`.

Answers at `/api/webhooks/v1/endpoints/:id`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
// Response: endpointArchivedResponseSchema, ../contract/src/webhook-rest.schemas.ts:177
interface Response {
  data: {
    archived: true;
  };
}
```

#### `POST /endpoints/:id/roll-secret` · `postApiWebhooksV1EndpointsByIdRollSecret`

Roll an endpoint's signing secret

Permission `webhookEndpoints:manage`. Declared at `src/transport/webhook.rest.ts:267`.

Answers at `/api/webhooks/v1/endpoints/:id/roll-secret`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
// Body: rollEndpointSecretBodySchema, ../contract/src/webhook-rest.schemas.ts:348
type Body = Record<string, unknown>;
type Response = z.infer<typeof endpointWithSecretResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:168
```

#### `POST /endpoints/:id/test` · `postApiWebhooksV1EndpointsByIdTest`

Send a test event to an endpoint

Permission `webhookEndpoints:manage`. Declared at `src/transport/webhook.rest.ts:290`.

Answers at `/api/webhooks/v1/endpoints/:id/test`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
// Body: testEndpointBodySchema, ../contract/src/webhook-rest.schemas.ts:353
type Body = Record<string, unknown>;
// Response: testFireResponseSchema, ../contract/src/webhook-rest.schemas.ts:340
interface Response {
  data: {
    delivered: boolean;
    response_status: number | null;
    response_body?: string;
    error?: string;
  };
}
```

#### `GET /endpoints/:id/deliveries` · `getApiWebhooksV1EndpointsByIdDeliveries`

List an endpoint's delivery attempts

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:325`.

Answers at `/api/webhooks/v1/endpoints/:id/deliveries`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
// Query: deliveriesQuerySchema, ../contract/src/webhook-rest.schemas.ts:287
interface Query {
  cursor?: string;
  limit?: number;
}
type Response = z.infer<typeof deliveryListResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:145
```

#### `GET /endpoints/:id/health` · `getApiWebhooksV1EndpointsByIdHealth`

Read an endpoint's delivery health

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:364`.

Answers at `/api/webhooks/v1/endpoints/:id/health`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
type Response = z.infer<typeof healthResponseSchema>; // ../contract/src/webhook-rest.schemas.ts:336
```

#### `GET /event-types` · `getApiWebhooksV1EventTypes`

List subscribable event types

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:394`.

Answers at `/api/webhooks/v1/event-types`.

```typescript
// Response: eventTypeListResponseSchema, ../contract/src/webhook-rest.schemas.ts:135
interface Response {
  data: {
    type: string;
    family: string;
    schema_version: string;
    is_emitting: boolean;
    description: string;
  }[];
}
```

#### `GET /events` · `getApiWebhooksV1Events`

List emitted events

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:417`.

Answers at `/api/webhooks/v1/events`.

```typescript
// Query: eventsQuerySchema, ../contract/src/webhook-rest.schemas.ts:304
interface Query {
  type?: string;
  from: number;
  to: number;
  cursor?: string;
  limit?: number;
}
// Response: webhookEventListResponseSchema, ../contract/src/webhook-rest.schemas.ts:155
interface Response {
  data: {
    id: string;
    type: string;
    created: string;
    schema_version: string;
    data: Record<string, unknown>;
  }[];
  next_cursor: string | null;
}
```

#### `GET /events/:id` · `getApiWebhooksV1EventsById`

Get one emitted event

Permission `webhookEndpoints:view`. Declared at `src/transport/webhook.rest.ts:445`.

Answers at `/api/webhooks/v1/events/:id`.

```typescript
type Params = z.infer<typeof endpointIdParams>; // src/transport/webhook.rest.ts:34
// Response: webhookEventResponseSchema, ../contract/src/webhook-rest.schemas.ts:184
interface Response {
  data: {
    id: string;
    type: string;
    created: string;
    schema_version: string;
    data: Record<string, unknown>;
  };
}
```

## tRPC transport

### `webhookEndpoints`

Contract `../contract/src/webhook-endpoint.trpc.ts:104`, router `src/transport/webhook-endpoint.trpc.ts:13`.

| Procedure                     | Kind     | Gate                                 | Input                                    | Output                            |
| ----------------------------- | -------- | ------------------------------------ | ---------------------------------------- | --------------------------------- |
| `webhookEndpoints.eventTypes` | query    | Permission `webhookEndpoints:view`   | `webhookEndpointOrganizationScopeSchema` | inline                            |
| `webhookEndpoints.list`       | query    | Permission `webhookEndpoints:view`   | `webhookEndpointOrganizationScopeSchema` | inline                            |
| `webhookEndpoints.deliveries` | query    | Permission `webhookEndpoints:view`   | `webhookEndpointDeliveriesInputSchema`   | `webhookDeliveryPageSchema`       |
| `webhookEndpoints.create`     | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointCreateInputSchema`       | `webhookEndpointWithSecretSchema` |
| `webhookEndpoints.health`     | query    | Permission `webhookEndpoints:view`   | `webhookEndpointScopeSchema`             | `webhookEndpointHealthSchema`     |
| `webhookEndpoints.update`     | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointUpdateInputSchema`       | `webhookEndpointViewSchema`       |
| `webhookEndpoints.rollSecret` | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointScopeSchema`             | `webhookEndpointWithSecretSchema` |
| `webhookEndpoints.enable`     | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointScopeSchema`             | `webhookEndpointViewSchema`       |
| `webhookEndpoints.disable`    | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointScopeSchema`             | `webhookEndpointViewSchema`       |
| `webhookEndpoints.archive`    | mutation | Permission `webhookEndpoints:manage` | `webhookEndpointScopeSchema`             | inline                            |

```typescript
// webhookEndpoints.eventTypes
// Input: webhookEndpointOrganizationScopeSchema, ../contract/src/webhook-endpoint.trpc.ts:26
interface Input {
  organizationId: string;
}
// Output: inline, ../contract/src/webhook-endpoint.trpc.ts:108
type Output = {
  type: string;
  family: string;
  schemaVersion: "1";
  isEmitting: boolean;
  isOptInOnly?: boolean;
  description: string;
}[];

// webhookEndpoints.list
type Input = z.infer<typeof webhookEndpointOrganizationScopeSchema>; // ../contract/src/webhook-endpoint.trpc.ts:26
// Output: webhookEndpointViewSchema.array() (inline, ../contract/src/webhook-endpoint.trpc.ts:112)

// webhookEndpoints.deliveries
// Input: webhookEndpointDeliveriesInputSchema, ../contract/src/webhook-endpoint.trpc.ts:65
interface Input {
  organizationId: string;
  endpointId: string;
  limit?: number;
  cursor?: {
    firedAt: unknown;
    id: string;
  };
}
type Output = z.infer<typeof webhookDeliveryPageSchema>; // ../contract/src/webhook.ts:170

// webhookEndpoints.create
type Input = z.infer<typeof webhookEndpointCreateInputSchema>; // ../contract/src/webhook-endpoint.trpc.ts:82
type Output = z.infer<typeof webhookEndpointWithSecretSchema>; // ../contract/src/webhook.ts:137

// webhookEndpoints.health
// Input: webhookEndpointScopeSchema, ../contract/src/webhook-endpoint.trpc.ts:36
interface Input {
  organizationId: string;
  endpointId: string;
}
// Output: webhookEndpointHealthSchema, ../contract/src/webhook.ts:122
interface Output {
  status: "ACTIVE" | "DISABLED";
  disabledReason: string | null;
  failingSince: unknown | null;
  lastSuccessAt: unknown | null;
  lastFailureAt: unknown | null;
  oldestUndeliveredAgeMs: number | null;
  dlqDepth: number;
  sendsPerMinute: number;
  successRate: number | null;
  p95LatencyMs: number | null;
}

// webhookEndpoints.update
type Input = z.infer<typeof webhookEndpointUpdateInputSchema>; // ../contract/src/webhook-endpoint.trpc.ts:102
type Output = z.infer<typeof webhookEndpointViewSchema>; // ../contract/src/webhook.ts:92

// webhookEndpoints.rollSecret
type Input = z.infer<typeof webhookEndpointScopeSchema>; // ../contract/src/webhook-endpoint.trpc.ts:36
type Output = z.infer<typeof webhookEndpointWithSecretSchema>; // ../contract/src/webhook.ts:137

// webhookEndpoints.enable
type Input = z.infer<typeof webhookEndpointScopeSchema>; // ../contract/src/webhook-endpoint.trpc.ts:36
type Output = z.infer<typeof webhookEndpointViewSchema>; // ../contract/src/webhook.ts:92

// webhookEndpoints.disable
type Input = z.infer<typeof webhookEndpointScopeSchema>; // ../contract/src/webhook-endpoint.trpc.ts:36
type Output = z.infer<typeof webhookEndpointViewSchema>; // ../contract/src/webhook.ts:92

// webhookEndpoints.archive
type Input = z.infer<typeof webhookEndpointScopeSchema>; // ../contract/src/webhook-endpoint.trpc.ts:36
// Output: inline, ../contract/src/webhook-endpoint.trpc.ts:144
type Output = unknown;
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `webhook_delivery` (aggregate `webhook_spend_delivery`)

Declared at `src/eventing/webhook-delivery.pipeline.ts:77`. Events: `webhookSpendDeliveryRequestedEventSchema`, `webhookGovernanceDeliveryRequestedEventSchema`.

The chain builds early when `!input.deliveryProcess || !input.governanceProcess || !input.gatewayEvents || !input.prune` (`src/eventing/webhook-delivery.pipeline.ts:92`); the rows built only past that return say so. The caller's arguments decide which role gets which build.

| Kind            | Name                              | Handles                                                                                 | Declared at                                     | Built                |
| --------------- | --------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------- |
| command         | –                                 | –                                                                                       | `src/eventing/webhook-delivery.pipeline.ts:85`  | always               |
| command         | `requestGovernanceDelivery`       | –                                                                                       | `src/eventing/webhook-delivery.pipeline.ts:90`  | always               |
| process manager | `webhookDelivery`                 | ≈ applier `input.deliveryProcess`                                                       | `src/eventing/webhook-delivery.pipeline.ts:98`  | past the early build |
| process manager | `governanceEventsDelivery`        | ≈ applier `input.governanceProcess`                                                     | `src/eventing/webhook-delivery.pipeline.ts:99`  | past the early build |
| process manager | `webhookDeliveryPrune`            | every 1 d (`WEBHOOK_DELIVERY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `prune` | `src/eventing/webhook-delivery.pipeline.ts:100` | past the early build |
| peer subscriber | `gatewaySpendAdmittedDelivery`    | `lw.gateway.spend.admitted` from [gateway](../../gateway/README.md)                     | `src/eventing/webhook-delivery.pipeline.ts:107` | past the early build |
| peer subscriber | `gatewaySpendConfirmedDelivery`   | `lw.gateway.spend.confirmed` from [gateway](../../gateway/README.md)                    | `src/eventing/webhook-delivery.pipeline.ts:108` | past the early build |
| peer subscriber | `gatewaySpendFailedDelivery`      | `lw.gateway.spend.failed` from [gateway](../../gateway/README.md)                       | `src/eventing/webhook-delivery.pipeline.ts:109` | past the early build |
| peer subscriber | `gatewaySpendSettledDelivery`     | `lw.gateway.spend.settled` from [gateway](../../gateway/README.md)                      | `src/eventing/webhook-delivery.pipeline.ts:110` | past the early build |
| peer subscriber | `gatewayBudgetCrossingDelivery`   | `lw.governance.budget_crossing` from [gateway](../../gateway/README.md)                 | `src/eventing/webhook-delivery.pipeline.ts:111` | past the early build |
| peer subscriber | `gatewayVkLifecycleDelivery`      | `lw.governance.vk_lifecycle` from [gateway](../../gateway/README.md)                    | `src/eventing/webhook-delivery.pipeline.ts:112` | past the early build |
| retention       | `≈ input.retention`               | –                                                                                       | `src/eventing/webhook-delivery.pipeline.ts:91`  | always               |
| lane aliases    | `≈ MAIN_DELIVERY_MANAGER_ALIASES` | –                                                                                       | `src/eventing/webhook-delivery.pipeline.ts:113` | past the early build |

### Pipeline `webhook_trace_erasure` (aggregate `webhook_trace_erasure`)

Declared at `src/eventing/webhook-trace-erasure.pipeline.ts:162`. Events: `webhookTraceRowsErasedEventSchema`, `webhookTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                          |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/webhook-trace-erasure.pipeline.ts:167` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/webhook-trace-erasure.pipeline.ts:168` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/webhook-trace-erasure.pipeline.ts:169` |

### Tasks

Run by the tasks process, before serve.

| Task                        | Class                         | Declared at                                      |
| --------------------------- | ----------------------------- | ------------------------------------------------ |
| `webhook-signature-vectors` | `WebhookSignatureVectorsTask` | `src/tasks/webhook-signature-vectors.task.ts:13` |

## Configuration

| Kind   | Leaf                         | Environment variable                        | Declared at                            |
| ------ | ---------------------------- | ------------------------------------------- | -------------------------------------- |
| config | `allowInsecureLocalUrls`     | `WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS`          | `../contract/src/webhook.config.ts:17` |
| config | `allowAmbientAwsCredentials` | `WEBHOOKS_UNSAFE_ALLOW_AMBIENT_CREDENTIALS` | `../contract/src/webhook.config.ts:18` |
| config | `isSaas`                     | `IS_SAAS`                                   | `../contract/src/webhook.config.ts:20` |
| config | `outboundProxy`              | `HTTPS_PROXY`                               | `../contract/src/webhook.config.ts:22` |

<!-- readme:generated:end -->
