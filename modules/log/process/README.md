# @langwatch/log-process

The server half of [log](../README.md). Logs: receiving OTLP logs, canonicalising and recording them, and reading a trace's logs.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("log").withRepositories(logRepositories).withApi(LogModule).withTransports(otlpLogsRest).withEventing(logEventing).withEventing(logTraceErasureEventing).withDoors(…)`, `src/log.module.ts:11`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`LogApi`)

The portable canonical log capability shared by process features.

Peers call these through the token, declared at `../contract/src/log.api.ts:39`; nothing else in this package is public.

#### `prepareCanonicalLogRecords`

```typescript
prepareCanonicalLogRecords(input: { tenantId: string; organizationId: string; request: unknown; piiRedactionLevel: LogPiiRedactionLevel; acceptedAt?: number; }): Promise<LogPreparation>;
```

#### `receiveOtlpLogs`

One exporter request the logs door verified: allowance, parse, then collection.

```typescript
receiveOtlpLogs(input: { request: OtlpDoorRequest; credential: OtlpIngestCredential; }): Promise<LogOtlpDoorResult>;
```

#### `collectOtlpLogs`

Prepares and records one OTLP log export, for a receiver that authenticated it itself.

```typescript
collectOtlpLogs(input: LogCollectionInput): Promise<LogRequestCollectionResult>;
```

#### `recordCanonicalLogRecords`

Sends prepared records onto the `log_processing` pipeline for durable storage.

```typescript
recordCanonicalLogRecords(records: readonly CanonicalLogRecord[]): Promise<void>;
```

#### `countStoredLogContent`

One project's stored log records that hold a field of a dropped category, for staff (ADR-202). Reads field names, never a value; a record the drop already ran on is left out.

```typescript
countStoredLogContent(input: StoredContentQuery): Promise<StoredLogContent>;
```

## REST transport

### `otlpLogsRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/otlp-logs.rest.ts:127`  |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | otlp_ingest                            |

#### `POST /api/otel/v1/logs` · `ingestOtlpLogs`

Authenticated: the OTLP ingest door's resolved key is the whole gate, as on main. Credential `otlp_ingest`. Hidden from the OpenAPI document. Declared at `src/transport/otlp-logs.rest.ts:133`.

Answers at `/api/otel/v1/logs`.

```typescript
// Rawbody: "bytes" (inline, src/transport/otlp-logs.rest.ts:137)
// Response: inline, src/transport/otlp-logs.rest.ts:140
type Response = unknown;
```

## tRPC transport

None: this module declares no tRPC router.

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `log_trace_erasure` (aggregate `log_trace_erasure`)

Declared at `src/eventing/log-trace-erasure.pipeline.ts:162`. Events: `logTraceRowsErasedEventSchema`, `logTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                      |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/log-trace-erasure.pipeline.ts:167` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/log-trace-erasure.pipeline.ts:168` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/log-trace-erasure.pipeline.ts:169` |

### Pipeline `log_processing` (aggregate `log`)

Declared at `src/eventing/log.pipeline.ts:54`. Events: `canonicalLogRecordReceivedEventSchema`.

| Kind                      | Name                                                                                           | Handles | Declared at                       |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ------- | --------------------------------- |
| command                   | `recordLogRecord`                                                                              | –       | `src/eventing/log.pipeline.ts:69` |
| ClickHouse map projection | `≈ CanonicalLogStorageMapProjection.create({ store: deps.canonicalLogAppendStore, shardCount…` | –       | `src/eventing/log.pipeline.ts:59` |
| retention                 | `≈ deps.retention`                                                                             | –       | `src/eventing/log.pipeline.ts:66` |

## Configuration

| Kind   | Leaf               | Environment variable    | Declared at                       |
| ------ | ------------------ | ----------------------- | --------------------------------- |
| config | `processingShards` | `LOG_PROCESSING_SHARDS` | `../contract/src/log.config.ts:9` |

<!-- readme:generated:end -->
