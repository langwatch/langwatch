import { LangWatchQLUnavailableError } from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import {
  type LangWatchQLCapabilityDomain,
  type LangWatchQLExecutorRepository,
  type LangWatchQLRoute,
  type LangWatchQLRouter,
  type LangWatchQLTarget,
  PLAIN_CAPABILITY_DOMAIN,
} from "../repositories/langwatch-ql-executor.repository.ts";
import type { LangWatchQLPlacementGateService } from "./langwatch-ql-placement-gate.service.ts";

const logger = createLogger("langwatch:analytics:lwql");

type LangWatchQLRouteDependencies = {
  readonly executor: LangWatchQLRouter | null;
  readonly placement: Pick<LangWatchQLPlacementGateService, "admit">;
  /** What a run's database is when its route names none, or there is no route. */
  readonly database: string;
};

/** Where a run leaves the ClickHouse its route chose, for the count of a run refused after it. */
export interface LangWatchQLRunPlacement {
  target: LangWatchQLTarget;
}

/** A run's input carrying its placement holder, when its caller counts the run's refusals. */
export type LangWatchQLPlacedRun = Readonly<{ placement?: LangWatchQLRunPlacement | undefined }>;

/** Where a run goes: the placement gate, then the route, then the executor it must hold. */
export class LangWatchQLRouteService {
  static create(deps: LangWatchQLRouteDependencies): LangWatchQLRouteService {
    return new LangWatchQLRouteService(deps);
  }

  private constructor(private readonly deps: LangWatchQLRouteDependencies) {}

  /**
   * The placement gate, then the route, once and before anything is judged (ADR-200): a refused
   * run resolves no route and builds no routed executor. With no executor there is no route: the
   * run is judged on the shared database, then refused by `getExecutor`: policy refusal first.
   */
  async admittedRoute({
    tenantIds,
    placement,
  }: { readonly tenantIds: readonly string[] } & LangWatchQLPlacedRun): Promise<{
    readonly executor?: LangWatchQLExecutorRepository;
    readonly database: string;
    readonly capabilityDomain: LangWatchQLCapabilityDomain;
  }> {
    const { executor } = this.deps;
    if (!executor)
      return { database: this.deps.database, capabilityDomain: PLAIN_CAPABILITY_DOMAIN };

    await this.deps.placement.admit({ projectIds: tenantIds });
    const route: LangWatchQLRoute = await executor.resolveRoute({ tenantIds });
    if (placement) placement.target = route.executor.target;
    return {
      executor: route.executor,
      database: route.database ?? this.deps.database,
      capabilityDomain: route.capabilityDomain ?? PLAIN_CAPABILITY_DOMAIN,
    };
  }

  /**
   * Fails closed. Checked at run time rather than in the constructor, so a deployment with no
   * LangWatchQL identity still serves the schema endpoint and refuses per request.
   */
  getExecutor({
    executor,
    tenantIds,
    kind,
  }: {
    readonly executor: LangWatchQLExecutorRepository | undefined;
    readonly tenantIds: readonly string[];
    readonly kind: "query" | "pass";
  }): LangWatchQLExecutorRepository {
    if (executor) return executor;

    logger.error(
      { projectIds: tenantIds },
      `LangWatchQL ${kind} refused: no restricted identity is provisioned`,
    );

    throw new LangWatchQLUnavailableError();
  }
}
