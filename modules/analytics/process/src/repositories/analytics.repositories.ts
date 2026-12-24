import type { AnalyticsAttributeKeysRepository } from "../features/unseen-attributes/repositories/analytics-attribute-keys.repository.ts";
import type { AnalyticsLangyKeyQueryRepository } from "./analytics-langy-key-query.repository.ts";
import type { AnalyticsEvaluationRepository } from "./analytics-persistence.repository.ts";
import type { AnalyticsRateLimitRepository } from "./analytics-rate-limit.repository.ts";
import type { AnalyticsRecencyRepository } from "./analytics-recency.repository.ts";
import type { AnalyticsSessionsRepository } from "./analytics-sessions.repository.ts";
import type { AnalyticsTraceRemovalHoldRepository } from "./analytics-trace-removal-hold.repository.ts";
import type { AnalyticsRepository } from "./analytics.repository.ts";
import type { FilterOptionsRepository } from "./filter-options.repository.ts";
import type { LangWatchQLAccessModelAnswerRepository } from "./langwatch-ql-access-model-answer.repository.ts";
import type { LangWatchQLAppFunctionStoreRepository } from "./langwatch-ql-app-function-store.repository.ts";
import type { LangWatchQLTenantRouting } from "./langwatch-ql-executor.repository.ts";
import type { LwqlKeyMapConflictRepository } from "./langwatch-ql-key-map-conflict.repository.ts";
import type { LangWatchQLPlacementRepository } from "./langwatch-ql-placement.repository.ts";
import type { LwqlProvisioningDatabase } from "./langwatch-ql-postgres.repository.ts";
import type { ClickHouseAdminStatements } from "./langwatch-ql-provisioning.repository.ts";
import type { LwqlUnconfirmedSinceRepository } from "./langwatch-ql-unconfirmed-since.repository.ts";

/**
 * Whether this deployment offers LangWatchQL (ADR-159): the credential-free ClickHouse target and
 * identity, plus what self-provisioning reads, built from the stores (Alex, 2026-09-28).
 */
export type LangWatchQlSupply = Readonly<{
  /** The stores' untenanted ClickHouse seam and credential-free target (ADR-159). */
  admin: Readonly<
    | { configured: false }
    | {
        configured: true;
        target: Readonly<{ url: string; database: string }>;
        statements: ClickHouseAdminStatements;
      }
    // A reader-only process (ADR-272 Decided 3): the target to connect to, no statements to send.
    | {
        configured: true;
        target: Readonly<{ url: string; database: string }>;
        statements: null;
      }
  >;
  /** The PostgreSQL endpoint the named collection dials, without credentials. */
  postgres: Readonly<
    | { configured: false }
    | {
        configured: true;
        host: string;
        port: number;
        database: string;
        schema: string;
        connectionLimit?: number;
      }
  >;
  database: () => LwqlProvisioningDatabase;
  /** The fleet's first failure to show the collection loaded, for the check's alert. */
  unconfirmedSince: LwqlUnconfirmedSinceRepository;
  /** Which ClickHouse a statement's projects live on: shared, or their organization's own. */
  routeTenantSet: LangWatchQLTenantRouting;
}>;

/** What the analytics module reads and counts, chosen once at boot. */
export interface AnalyticsRepositories {
  /** A raw tenant session, for the ClickHouse reads not yet behind a named repository. */
  readonly sessions: AnalyticsSessionsRepository;
  /** The timeseries and legacy reads over the analytics tables. */
  readonly analytics: AnalyticsRepository;
  /** The values a filter picker offers; `null` where no ClickHouse holds them. */
  readonly filterOptions: FilterOptionsRepository | null;
  /** The evaluation tables, opened with the retention peer's default, which no registry reads. */
  readonly evaluations: Readonly<{
    open(input: { defaultRetentionDays: () => number }): AnalyticsEvaluationRepository;
  }>;
  /** Where the server would keep the app functions, for the checkup's provisioning probe. */
  readonly appFunctionStore: LangWatchQLAppFunctionStoreRepository;
  /** The newest slim-table row per source, which the graph-alert heartbeat reads. */
  readonly recency: AnalyticsRecencyRepository;
  /** Which attribute keys a project's recent rows carry. */
  readonly attributeKeys: AnalyticsAttributeKeysRepository;
  /** The per-project window every LangWatchQL execution is counted against. */
  readonly rateLimits: AnalyticsRateLimitRepository;
  /** Projects a trace removal just voided the cached answers of, on every replica. */
  readonly traceRemovalHolds: AnalyticsTraceRemovalHoldRepository;
  /** Whether a tenant's rows are on the shared server: the LangWatchQL gate asks first. */
  readonly lwqlPlacement: LangWatchQLPlacementRepository;
  /** The fleet's last answer to whether the access model is provisioned, kept for minutes. */
  readonly lwqlAccessModelAnswer: LangWatchQLAccessModelAnswerRepository;
  /** Organisations whose pushed key map holds another organisation's project (ADR-200). */
  readonly lwqlKeyMapConflicts: LwqlKeyMapConflictRepository;
  /** Each query a Langy session key ran, by key id. */
  readonly langyKeyQueries: AnalyticsLangyKeyQueryRepository;
  readonly langWatchQl: LangWatchQlSupply;
}
