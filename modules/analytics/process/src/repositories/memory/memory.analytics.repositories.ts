import type { AppFunctionStoreProbe } from "../../features/app-functions/rules/langwatch-ql-app-function-store.rules.ts";
import { AnalyticsAttributeKeysRepository } from "../../features/unseen-attributes/repositories/analytics-attribute-keys.repository.ts";
import type { AttributeMapKeys } from "../../features/unseen-attributes/rules/langwatch-ql-attribute-reads.rules.ts";
import type { AnalyticsRepositories } from "../analytics.repositories.ts";
import { LangWatchQLAppFunctionStoreRepository } from "../langwatch-ql-app-function-store.repository.ts";
import { MemoryAnalyticsLangyKeyQueryRepository } from "./memory.analytics-langy-key-query.repository.ts";
import {
  MemoryAnalyticsEvaluationRepository,
  type MemoryEvaluationAnalyticsTable,
} from "./memory.analytics-persistence.repository.ts";
import { MemoryAnalyticsRateLimitRepository } from "./memory.analytics-rate-limit.repository.ts";
import { MemoryAnalyticsRecencyRepository } from "./memory.analytics-recency.repository.ts";
import { MemoryAnalyticsSessionsRepository } from "./memory.analytics-sessions.repository.ts";
import { MemoryAnalyticsTraceRemovalHoldRepository } from "./memory.analytics-trace-removal-hold.repository.ts";
import { MemoryAnalyticsRepository } from "./memory.analytics.repository.ts";
import { MemoryLangWatchQLAccessModelAnswerRepository } from "./memory.langwatch-ql-access-model-answer.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "./memory.langwatch-ql-key-map-conflict.repository.ts";
import { MemoryLangWatchQLPlacementRepository } from "./memory.langwatch-ql-placement.repository.ts";
import { MemoryLwqlUnconfirmedSinceRepository } from "./memory.langwatch-ql-unconfirmed-since.repository.ts";

/** The memory tier has no ClickHouse server to probe: it answers nothing, as a silent one does. */
class MemoryLangWatchQLAppFunctionStoreRepository extends LangWatchQLAppFunctionStoreRepository {
  static create(): MemoryLangWatchQLAppFunctionStoreRepository {
    return new MemoryLangWatchQLAppFunctionStoreRepository();
  }

  private constructor() {
    super();
  }

  findProbe(): Promise<AppFunctionStoreProbe[]> {
    return Promise.resolve([]);
  }
}

/** Trace and span rows are another module's writes, so this tier holds none to judge a key by. */
class MemoryAnalyticsAttributeKeysRepository extends AnalyticsAttributeKeysRepository {
  static create(): MemoryAnalyticsAttributeKeysRepository {
    return new MemoryAnalyticsAttributeKeysRepository();
  }

  private constructor() {
    super();
  }

  findCarriedKeys(): Promise<AttributeMapKeys[]> {
    return Promise.resolve([]);
  }
}

/** The "memory" tier: no ClickHouse or PostgreSQL server, so LangWatchQL is unavailable. */
export class MemoryAnalyticsRepositories {
  static readonly requires = [] as const;

  static create(): AnalyticsRepositories {
    // The evaluation twin writes this table; the recency twin reads it.
    const evaluationRows: MemoryEvaluationAnalyticsTable = new Map();
    const evaluations = MemoryAnalyticsEvaluationRepository.create({ table: evaluationRows });

    return {
      sessions: MemoryAnalyticsSessionsRepository.create(),
      analytics: MemoryAnalyticsRepository.create(),
      // No ClickHouse holds filter values here; the picker refuses at the call.
      filterOptions: null,
      evaluations: { open: () => evaluations },
      appFunctionStore: MemoryLangWatchQLAppFunctionStoreRepository.create(),
      recency: MemoryAnalyticsRecencyRepository.create({ evaluations: evaluationRows }),
      attributeKeys: MemoryAnalyticsAttributeKeysRepository.create(),
      rateLimits: MemoryAnalyticsRateLimitRepository.create(),
      traceRemovalHolds: MemoryAnalyticsTraceRemovalHoldRepository.create(),
      lwqlPlacement: MemoryLangWatchQLPlacementRepository.create(),
      lwqlAccessModelAnswer: MemoryLangWatchQLAccessModelAnswerRepository.create(),
      lwqlKeyMapConflicts: MemoryLwqlKeyMapConflictRepository.create(),
      langyKeyQueries: MemoryAnalyticsLangyKeyQueryRepository.create(),
      langWatchQl: {
        admin: { configured: false },
        postgres: { configured: false },
        // Read only where both targets are configured, which this tier never is.
        database: () => {
          throw new Error("Memory stores provide no PostgreSQL for LangWatchQL provisioning.");
        },
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
        routeTenantSet: () => Promise.resolve({ kind: "shared" }),
      },
    };
  }
}
