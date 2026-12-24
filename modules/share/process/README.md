# @langwatch/share-process

The server half of [share](../README.md). Share links: creating, resolving and revoking them, and the retention pin an active link holds on its trace.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("share").withRepositories(shareRepositories).withApi(ShareModule).withTransports(shareTrpcTransport, pinnedTraceTrpcTransport, sharePictureRest).provideMiddlewareContext(…).withEventing(shareTraceSharingRevocationEventing).withEventing(shareTraceRemovalHoldsEventing)`, `src/share.module.ts:13`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`ShareApi`)

Every share-link operation, plus the retention pin an active link holds. A pin is retention state, but a trace unpinned under a live link cannot be redeemed, so share is the door that guards it.

Peers call these through the token, declared at `../contract/src/share.api.ts:22`; nothing else in this package is public.

#### `listForResource`

```typescript
listForResource(input: ShareResourceInput): Promise<ShareLink[]>;
```

#### `resolveForViewer`

```typescript
resolveForViewer(input: ResolveShareInput): Promise<ShareWithProject>;
```

#### `createShare`

Refused in a personal project unless `userId` is its owner's (ADR-272).

```typescript
createShare(input: CreateShareInput): Promise<ShareLink>;
```

#### `revokeById`

```typescript
revokeById(input: RevokeShareInput): Promise<void>;
```

#### `unshare`

```typescript
unshare(input: ShareResourceInput): Promise<void>;
```

#### `countTraceShares`

How many trace links the project holds, asked before sharing is switched off.

```typescript
countTraceShares(input: ShareProjectScope): Promise<number>;
```

#### `revokeAllTraceShares`

```typescript
revokeAllTraceShares(projectId: string): Promise<void>;
```

#### `pinTrace`

In a closed personal project `by` must be able to see inside (ADR-272).

```typescript
pinTrace(input: PinTraceInput, by: { id: string }): Promise<PinnedTrace>;
```

#### `unpinTrace`

Held to the same as pinning.

```typescript
unpinTrace(input: TracePinInput, by: { id: string }): Promise<void>;
```

#### `findTracePin`

```typescript
findTracePin(input: TracePinInput): Promise<PinnedTrace | null>;
```

#### `listTracePins`

```typescript
listTracePins(input: ShareProjectScope): Promise<PinnedTrace[]>;
```

#### `getPictureAddresses`

Where share serves each outside picture while the link is live; nothing once it is not.

```typescript
getPictureAddresses(input: SharePictureAddressesInput): Promise<Record<string, string>>;
```

#### `findCachedPayload`

```typescript
findCachedPayload(input: SharedPayloadCacheInput): Promise<unknown>;
```

#### `cachePayload`

```typescript
cachePayload(input: SharedPayloadCacheInput & { payload: unknown }): Promise<void>;
```

## REST transport

### `sharePictureRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/share-picture.rest.ts:22` |
| Base URL    | none: each route's path is its address   |
| Addressing  | literal                                  |
| Credential  | browser                                  |

#### `GET /api/share/picture` · `proxySharePicture`

Public: signed URL: the seal names one outside address and one share link, and lapses within the hour; every ask is counted per link and per network address before the link is read, and every address is still fenced by the SSRF egress policy. Hidden from the OpenAPI document. Declared at `src/transport/share-picture.rest.ts:27`.

Answers at `/api/share/picture`.

```typescript
// Query: sharePictureQuerySchema, ../contract/src/share.ts:118
interface Query {
  sig: string;
}
// Response: inline, src/transport/share-picture.rest.ts:38
type Response = unknown;
```

## tRPC transport

### `pinnedTrace`

Contract `../contract/src/pinned-trace.trpc.ts:35`, router `src/transport/pinned-trace.trpc.ts:11`.

| Procedure                   | Kind     | Gate                        | Input                           | Output              |
| --------------------------- | -------- | --------------------------- | ------------------------------- | ------------------- |
| `pinnedTrace.pin`           | mutation | Permission `project:update` | `pinnedTracePinInputSchema`     | `pinnedTraceSchema` |
| `pinnedTrace.unpin`         | mutation | Permission `project:update` | `pinnedTraceScopeSchema`        | inline              |
| `pinnedTrace.getPin`        | query    | Permission `traces:view`    | `pinnedTraceScopeSchema`        | inline              |
| `pinnedTrace.listByProject` | query    | Permission `traces:view`    | `pinnedTraceProjectInputSchema` | inline              |

```typescript
// pinnedTrace.pin
// Input: pinnedTracePinInputSchema, ../contract/src/pinned-trace.trpc.ts:26
interface Input {
  projectId: string;
  traceId: string;
  reason?: string;
}
// Output: pinnedTraceSchema, ../../data-retention/contract/src/data-retention.ts:75
interface Output {
  id: string;
  projectId: string;
  traceId: string;
  userId: string | null;
  source: "manual" | "share";
  reason: string | null;
  createdAt: unknown;
}

// pinnedTrace.unpin
// Input: pinnedTraceScopeSchema, ../contract/src/pinned-trace.trpc.ts:16
interface Input {
  projectId: string;
  traceId: string;
}
// Output: inline, ../contract/src/pinned-trace.trpc.ts:42
type Output = unknown;

// pinnedTrace.getPin
type Input = z.infer<typeof pinnedTraceScopeSchema>; // ../contract/src/pinned-trace.trpc.ts:16
// Output: inline, ../contract/src/pinned-trace.trpc.ts:46
type Output = {
  id: string;
  projectId: string;
  traceId: string;
  userId: string | null;
  source: "manual" | "share";
  reason: string | null;
  createdAt: unknown;
} | null;

// pinnedTrace.listByProject
// Input: pinnedTraceProjectInputSchema, ../contract/src/pinned-trace.trpc.ts:33
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/pinned-trace.trpc.ts:50
type Output = {
  id: string;
  projectId: string;
  traceId: string;
  userId: string | null;
  source: "manual" | "share";
  reason: string | null;
  createdAt: unknown;
}[];
```

### `share`

Contract `../contract/src/share.trpc.ts:50`, router `src/transport/share.trpc.ts:11`.

| Procedure                    | Kind     | Gate                                      | Input                             | Output            |
| ---------------------------- | -------- | ----------------------------------------- | --------------------------------- | ----------------- |
| `share.listForResource`      | query    | Permission `traces:share and traces:view` | `shareListForResourceInputSchema` | inline            |
| `share.createShare`          | mutation | Permission `traces:share and traces:view` | `shareCreateInputSchema`          | `shareLinkSchema` |
| `share.revoke`               | mutation | Permission `traces:share`                 | `shareRevokeInputSchema`          | inline            |
| `share.countTraceShares`     | query    | Permission `project:manage`               | `shareProjectInputSchema`         | inline            |
| `share.revokeAllTraceShares` | mutation | Permission `project:update`               | `shareProjectInputSchema`         | inline            |

```typescript
// share.listForResource
// Input: shareListForResourceInputSchema, ../contract/src/share.trpc.ts:21
interface Input {
  projectId: string;
  resourceType: "TRACE" | "THREAD";
  resourceId: string;
}
// Output: shareLinkSchema.array() (inline, ../contract/src/share.trpc.ts:58)

// share.createShare
// Input: shareCreateInputSchema, ../contract/src/share.trpc.ts:40
interface Input {
  projectId: string;
  resourceType: "TRACE";
  resourceId: string;
  visibility?: "PUBLIC" | "ORGANIZATION" | "PROJECT";
  expiresAt?: string | unknown | null;
  maxViews?: number | null;
}
type Output = z.infer<typeof shareLinkSchema>; // ../contract/src/share.ts:31

// share.revoke
// Input: shareRevokeInputSchema, ../contract/src/share.trpc.ts:44
interface Input {
  projectId: string;
  id: string;
}
// Output: inline, ../contract/src/share.trpc.ts:67
type Output = unknown;

// share.countTraceShares
// Input: shareProjectInputSchema, ../contract/src/share.trpc.ts:48
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/share.trpc.ts:71
type Output = number;

// share.revokeAllTraceShares
type Input = z.infer<typeof shareProjectInputSchema>; // ../contract/src/share.trpc.ts:48
// Output: inline, ../contract/src/share.trpc.ts:75
type Output = unknown;
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `share_trace_removal_holds` (aggregate `global`)

Declared at `src/eventing/share-trace-removal-holds.pipeline.ts:36`.

| Kind            | Name                             | Handles                                                              | Declared at                                             |
| --------------- | -------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| peer subscriber | `shareHoldArchivedTracePayloads` | `lw.trace.archived` from [trace](../../trace/README.md)              | `src/eventing/share-trace-removal-holds.pipeline.ts:43` |
| peer subscriber | `shareHoldRestoredTracePayloads` | `lw.trace.restored` from [trace](../../trace/README.md)              | `src/eventing/share-trace-removal-holds.pipeline.ts:52` |
| peer subscriber | `shareHoldErasedTracePayloads`   | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/share-trace-removal-holds.pipeline.ts:58` |

### Pipeline `share_trace_sharing_revocation` (aggregate `global`)

Declared at `src/eventing/share-trace-sharing-revocation.pipeline.ts:40`.

| Kind            | Name                                    | Handles                                                                                    | Declared at                                                  |
| --------------- | --------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| peer subscriber | `shareProjectTraceSharingDisabled`      | `lw.project.trace_sharing_disabled` from [project](../../project/README.md)                | `src/eventing/share-trace-sharing-revocation.pipeline.ts:47` |
| peer subscriber | `shareOrganizationTraceSharingDisabled` | `lw.organization.trace_sharing_disabled` from [organization](../../organization/README.md) | `src/eventing/share-trace-sharing-revocation.pipeline.ts:64` |

## Configuration

None: no `static secrets` or `static config` leaf.

<!-- readme:generated:end -->
