import { DataPrivacyApi, type StoredContentQuery } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EventingCommands, OwnEventStore } from "@langwatch/eventing";
import {
  LogApi,
  LOG_DEFAULT_RETENTION_DAYS,
  logConfig,
  type CanonicalLogRecord,
  type LogApi as LogApiContract,
  type LogCollectionInput,
  type LogRequestCollectionResult,
  type LogPiiRedactionLevel,
  type LogOtlpDoorResult,
  type LogPreparation,
  type LogServerConfig,
  type StoredLogContent,
} from "@langwatch/log-contract";
import type { OtlpDoorRequest } from "@langwatch/otlp";
import { type OtlpIngestCredential } from "@langwatch/otlp/door";
import type { FeatureSetup } from "@langwatch/process";
import { TraceApi } from "@langwatch/trace-contract";

import type { LogTraceErasurePipeline } from "../eventing/log-trace-erasure.pipeline.ts";
import { LogProcessingAdapter, type LogProcessingPipeline } from "../eventing/log.pipeline.ts";
import type { LogRepositories } from "../repositories/log.repositories.ts";
import { CanonicalLogService } from "../services/canonical-log.service.ts";
import { LogErasedTraceService } from "../services/log-erased-trace.service.ts";
import { LogRequestCollectionService } from "../services/log-request-collection.service.ts";
import { LogTraceErasureService } from "../services/log-trace-erasure.service.ts";
import { OtlpLogReceiverService } from "../services/otlp-log-receiver.service.ts";
import { StoredLogContentService } from "../services/stored-log-content.service.ts";

type LogDependencies = Readonly<{
  dataPrivacy: typeof DataPrivacyApi;
  traces: typeof TraceApi;
  retention: typeof DataRetentionApi;
}>;
type LogSetup = FeatureSetup<LogDependencies, LogServerConfig, LogRepositories>;

/** The process-owned Log capability over private preparation, persistence and its pipeline. */
export class LogModule implements LogApiContract {
  static readonly contract = LogApi;
  static readonly config = logConfig;
  static readonly dependencies: LogDependencies = {
    dataPrivacy: DataPrivacyApi,
    traces: TraceApi,
    /** Each tenant's retention, which the log rows are stamped with. */
    retention: DataRetentionApi,
  };

  readonly #service: CanonicalLogService;
  readonly #pipeline: LogProcessingPipeline;
  readonly #receiver: OtlpLogReceiverService;
  readonly #collection: LogRequestCollectionService;
  readonly #traceErasure: LogTraceErasureService;
  readonly #storedContent: StoredLogContentService;
  #commands: EventingCommands<LogProcessingPipeline> | undefined;

  private constructor(parts: {
    service: CanonicalLogService;
    pipeline: LogProcessingPipeline;
    receiver: OtlpLogReceiverService;
    collection: LogRequestCollectionService;
    traceErasure: LogTraceErasureService;
    storedContent: StoredLogContentService;
  }) {
    this.#service = parts.service;
    this.#pipeline = parts.pipeline;
    this.#receiver = parts.receiver;
    this.#collection = parts.collection;
    this.#traceErasure = parts.traceErasure;
    this.#storedContent = parts.storedContent;
  }

  static create({ dependencies, repositories, config }: LogSetup): LogModule {
    const repository = repositories.logRecords;
    const service = CanonicalLogService.create({ redaction: dependencies.dataPrivacy });
    const erasedTraces = LogErasedTraceService.create({ traces: dependencies.traces });
    const traceErasure = LogTraceErasureService.create({ rows: repository });
    const pipeline = LogProcessingAdapter.create({
      repository,
      erasedTraces,
      erasure: traceErasure,
      defaultRetentionDays: LOG_DEFAULT_RETENTION_DAYS,
      logCommandShardCount: CanonicalLogService.resolveLogCommandShardCount(
        config.processingShards,
      ),
      retention: {
        resolve: (tenantId) =>
          dependencies.retention.getResolvedForProject({ projectId: tenantId }),
      },
    }).build();
    const collection = LogRequestCollectionService.create({
      traces: dependencies.traces,
      logs: service,
      erasedTraces,
      recordLogRecords: (records) => app.recordCanonicalLogRecords(records),
    });
    const app: LogModule = new LogModule({
      service,
      pipeline,
      receiver: OtlpLogReceiverService.create({ traces: dependencies.traces, collection }),
      collection,
      traceErasure,
      storedContent: StoredLogContentService.create({
        stored: repositories.storedContent,
        rules: dependencies.dataPrivacy,
      }),
    });
    return app;
  }

  prepareCanonicalLogRecords(input: {
    tenantId: string;
    organizationId: string;
    request: unknown;
    piiRedactionLevel: LogPiiRedactionLevel;
    acceptedAt?: number;
  }): Promise<LogPreparation> {
    return this.#service.prepareCanonicalLogRecords(input);
  }

  receiveOtlpLogs(input: {
    request: OtlpDoorRequest;
    credential: OtlpIngestCredential;
  }): Promise<LogOtlpDoorResult> {
    return this.#receiver.receive(input);
  }

  collectOtlpLogs(input: LogCollectionInput): Promise<LogRequestCollectionResult> {
    return this.#collection.handleOtlpLogRequest(input);
  }

  async recordCanonicalLogRecords(records: readonly CanonicalLogRecord[]): Promise<void> {
    if (records.length === 0) return;
    if (!this.#commands) {
      throw new Error("log_processing pipeline senders are not connected yet");
    }
    await this.#commands.recordLogRecord.sendBatch([...records]);
  }

  countStoredLogContent(input: StoredContentQuery): Promise<StoredLogContent> {
    return this.#storedContent.countStoredLogContent(input);
  }

  /** The pipeline this module registers, built once; its event store goes to the trace erasure. */
  eventingPipeline({ eventStore }: { eventStore?: OwnEventStore } = {}): LogProcessingPipeline {
    this.#traceErasure.bindRecordEvents(eventStore);
    return this.#pipeline;
  }

  /** Binds the built pipeline's own senders; every write goes through them. */
  connectCommands(commands: EventingCommands<LogProcessingPipeline>): void {
    this.#commands = commands;
  }

  /** log_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline(): LogTraceErasurePipeline {
    return this.#traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<LogTraceErasurePipeline>): void {
    this.#traceErasure.connect(commands);
  }
}
