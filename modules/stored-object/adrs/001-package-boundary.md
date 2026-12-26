# ADR-001: Stored Objects is a one-row feature over existing storage

**Date:** 2026-08-22

**Status:** Proposed

**Behavioural contract:**
[Stored Objects service and API](../specs/stored-objects.feature)

**Related:**
[ADR-101: feature package surfaces](../../../../dev/docs/adr/101-feature-package-surfaces.md),
[ADR-102: runtime composition roots](../../../../dev/docs/adr/102-runtime-composition-roots.md),
[ADR-103: Standard Schema API boundary](../../../../dev/docs/adr/103-standard-schema-api-boundary.md),
[strict feature source layout](../../../architecture-enforcer/adrs/002-versioned-strict-feature-layout.md),
[RPC-first API registration](../../../api/adrs/101-rpc-first-fluent-registration.md),
[system migrations](../../../system-migrations/README.md),
[mandatory API authorization](../../../../specs/security/api-endpoint-authorization.feature),
and [ADR-040: durable stored-object offload](../../../../dev/docs/adr/040-durable-stored-object-offload-for-evaluation-inputs.md).

## Context

Stored Objects already stores content-addressed bytes through the application's
S3, Azure Blob and local-filesystem drivers. Metadata currently lives in the
mutable ClickHouse `stored_objects` table. It is small, keyed operational state,
so Postgres is a better long-term authority.

The feature needs a portable contract, a class-based service and store, a public
API, the existing application tRPC compatibility surface, byte delivery, and a
system migration from ClickHouse. It does not need a new storage platform or an
event-sourced workflow for every provider operation.

## Decision

Stored Objects lives in `modules/stored-object` as two packages:

```text
modules/stored-object/
├── contract/   # portable schemas, errors, RPC declarations and service contract
├── server/     # concrete store, service, migration and API registration
├── adrs/
└── specs/
```

There is no Stored Objects web package and no separate object-storage package.
The server package does not import the application. Application composition
adapts the storage implementation already present in
`platform/app/src/server/stored-objects`.

### Persistence

One Postgres row is the complete operational state; no parallel lifecycle or
projection persistence is part of this feature boundary.

Stored Objects adds exactly one domain table, `StoredObject`:

```text
StoredObject
  tenantId
  id
  status                       pending | uploading | available | deleted | failed
  purpose
  ownerKind
  ownerId
  filename
  storageProvider
  storageDestinationId
  storageProviderRelativeId
  sha256
  sizeBytes
  mediaType
  mediaTypeVerified
  generation
  audiences
  expiresAt
  availableAt
  deletedAt
  source
  legacyFingerprint
  createdAt
  updatedAt
```

`tenantId` is the project ID. `(tenantId, id)` is the primary key. Provider and
provider-relative identity replace a persisted delivery URL; the application
adapter resolves them through trusted configuration.

The row is primary operational state, not an event projection. Stored Objects
defines no lifecycle event family, replay cursor, operation table, audience
table, location table or idempotency table. The generic system-migration
tenant state remains owned by `@langwatch/system-migrations`.

The one exception is the scheduled upload reaper (#9666), the
`stored_object_maintenance` pipeline. It declares no events. Its global process
manager holds a process state, a scheduled wake, one `reap` intent and an outbox
whose lease is its claim, all in the generic `@langwatch/eventing` process store.
That state records when the sweep last ran, not any object's lifecycle, so the
row stays the only lifecycle state.

### Classes own behaviour

`StoredObjectStore` is the abstract class boundary for the table and
`PostgresStoredObjectStore` is its concrete class implementation.
`StoredObjectService` is the concrete class that owns validation, content
identity, storage calls and state changes.
`ClickHouseImportStoredObjectMigration` is the concrete system-migration class.
API registration and the application storage adapter are classes as well.

There is no `StoredObjectProjection`, because there is no event fold to
project. Pure value helpers are allowed, but stores, projections when one
actually exists, and services are never object literals or free-function
factories.

### Dependencies

Stored Objects depends on its portable contract, the system-migration contract,
the unified API package, and narrow storage capabilities supplied by the app.
It does not depend on application source, provider SDKs, or Eventing.

#### Existing storage is reused

The portable contract owns the provider-neutral storage URI format and safe
redaction. Application composition supplies the existing S3, Azure Blob and
local-filesystem drivers, their lazy scheme registry, and validated destination
and credential config. The future `StoredObjectStorage` adapter uses that same
registry for write, stat, read, delete and optional direct upload; it does not
recreate provider credentials or destination selection.

Internal writes remain content addressed by authenticated project and SHA-256.
They write through the existing registry and then upsert an `available` row. If
the row write fails after new bytes were written, the service attempts
compensating deletion. Repeating the same verified write is safe.

For direct upload, the service persists a `pending` row with `expiresAt` before
returning a signed target for the final content-addressed location. Confirmation
checks the target's length and checksum and changes the same row to `available`.
A bounded cleanup pass finds expired `pending` rows, deletes their bytes and
marks them `failed`. No direct-upload target is offered when the selected
existing driver cannot support it.

When uploads go through LangWatch, the signed upload route moves the row to
`uploading` while the bytes stream, with a deadline past the api's body limit.
Once they land it moves the row back to `pending` with the digest the write took.
The cleanup pass also takes expired `uploading` rows.

Deletion first changes the row to `deleted`, immediately denying delivery, and
then attempts physical deletion. A bounded cleanup pass retries deleted rows
whose provider bytes remain. The same row retains the provider-relative
identity required for that retry.

These operations deliberately use ordinary database updates and idempotent
provider calls. This decision does not promise distributed exactly-once
execution or model provider timeouts as a new transaction system.

### Public surfaces and transports

The public surface registers four POST RPC operations through `@langwatch/api`:

```text
storedObjects.createUpload
storedObjects.confirmUpload
storedObjects.get
storedObjects.delete
```

The contract package supplies their Standard Schema inputs, outputs and handled
errors. The API package supplies routing, validation, OpenAPI, telemetry, error
mapping, authorization registration and rate limiting. Stored Objects declares
permissions and `.withRateLimit()`; it does not introduce a separate rate-plan
framework.

The application keeps tRPC separate. Its existing Stored Objects compatibility
procedure delegates to the same composed service rather than constructing
another one. GET/HEAD byte delivery remains a streaming data-plane route and is
not forced into RPC.

Project identity comes from authenticated context. Public create and confirm
require `project:update`, get requires `project:view`, and delete requires
`project:manage`. In a closed personal project create, confirm and delete ask
`project:view` as well (ADR-272). Stored Objects does not persist a second audience-grant model;
feature-specific authorization remains with the feature resolving the object.

#### Legacy id-only delivery owner resolution

The historical `GET` and `HEAD /api/files/:id` transport has no project scope,
so process composition also creates one server-only `StoredObjectOwnerResolver`.
This is a distinct trust boundary from the ordinary project-scoped service: it
may fan out to every configured ClickHouse instance only to identify the owner,
then the transport authorizes that project before reading bytes. The resolver's
private adapter preserves the current parallel fan-out, first healthy hit,
per-target failure collection and degraded-without-hit error. The transport
maps that concrete error to its existing `502` response; it never treats a
partially unavailable fan-out as object absence. Project-scoped URLs do not
invoke this resolver.

### Contracts and validation

The contract package owns portable Zod 4 schemas, commands, results, concrete
errors, and the abstract service capability. REST or RPC registration consumes
those schemas through Standard Schema; tRPC compatibility remains an app-owned
adapter over the same service.

### Errors

The service throws concrete errors for absence, unavailable bytes, integrity
failure, expiry, and unsupported direct upload. The API boundary maps only
declared handled errors and does not expose provider or persistence details.

### Runtime and registration

App and worker composition roots construct the storage adapter, store, service,
API class, and system migration explicitly. Existing scheduled work invokes the
service's bounded cleanup methods; cleanup does not need another feature
service. Package imports have no registration side effects and create no
alternate application container.

#### ClickHouse migration

`ClickHouseImportStoredObjectMigration` implements the existing
`SystemMigration` contract. For each organization it pages projects, pages
their latest legacy ClickHouse rows, validates bounded scalar values, parses the
existing storage URI through the application adapter, and directly upserts the
Postgres row while preserving the object ID and byte location.

The import is idempotent. A row already represented by equal or newer Postgres
state is unchanged. Invalid input parks the tenant with a bounded report; it
does not create an event or a second quarantine store.

The rollout uses the startup mode required by ADR-133. The process validates the
migration configuration and declarations, imports every latest legacy row while
preserving its object ID, storage location and metadata, and keeps all replicas
out of readiness until durable finalization succeeds. Before the final scan,
all old writers must stop or be fenced. The final scan then proves that every
latest legacy row is represented in Postgres; only after that proof may the
Postgres-backed service be constructed and traffic start.

A missing writer drain, an import failure, an incomplete final scan, or an
operator intervention blocks readiness and leaves the migration unfinished.
Completion is durable and shared across replicas, so a second replica observes
the same finalized state rather than serving from a partial import. There is no
cloud-only rollout, soak period, operator confirmation step, second migration,
indefinite dual-write period or bidirectional reconciliation.

The migration helper exists, but process startup wiring and the readiness gate
remain pending; this ADR records the required contract rather than claiming
that cutover is implemented.

### Environment and configuration

Stored Objects reads no environment variables. Runtime composition supplies
validated storage selection, upload expiry, cleanup batch size, and API rate
limits as narrow typed configuration.

## Alternatives considered

An event-sourced lifecycle with separate write, object and project process
managers was rejected because the operational state and recovery needs fit in
the one row. A new neutral object-storage package was rejected because the
application already has the required registry, drivers and destination logic.
Keeping ClickHouse as the permanent keyed read authority was rejected because
this is operational rather than analytical state.

## Consequences

- Stored Objects has one table, one store, one ordinary service and one migration class.
- The legacy id-only delivery compatibility path additionally has one
  process-owned, server-only owner resolver with its own cross-tenant trust
  boundary; it does not expose a public Stored Objects operation.
- Existing provider code remains the only provider implementation.
- Postgres becomes ordinary read and lifecycle authority after migration.
- ClickHouse migration requires an explicit old-writer drain before cutover.
- Startup readiness stays blocked until durable finalization is visible to every replica.
- The existing migration helper is present; process wiring and readiness integration remain work to do.
- Pending upload and deletion cleanup are bounded scans of the same table.
- The design accepts ordinary retry and compensation rather than distributed
  exactly-once guarantees.
- Trace extraction, evaluation offload, rendering, provider migration,
  deployment and project-deletion policy remain with their existing owners.
