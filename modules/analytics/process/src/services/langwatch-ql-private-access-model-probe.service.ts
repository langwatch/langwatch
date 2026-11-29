import {
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";

import { createLogger } from "@langwatch/observability";

import type { LangWatchQLAccessModelAnswer } from "../repositories/langwatch-ql-access-model-answer.repository.ts";
import type { LangWatchQLRouter } from "../repositories/langwatch-ql-executor.repository.ts";

const logger = createLogger("langwatch:analytics:lwql:private-access-model-probe");

/** One row, if the reader can see any: the view is keyed by tenant, so none is expected. */
const PROBE_SQL = "SELECT 1 AS visible FROM traces LIMIT 1";

/** The ClickHouse error code a reason carries, where the driver set one. */
function clickhouseCodeOf(reasons: readonly Error[]): string | undefined {
  const code = reasons.map((each) => (each as { code?: unknown }).code).find(Boolean);
  return code === undefined ? undefined : String(code);
}

/**
 * Asks a private ClickHouse whether its access model is in place, as the organisation's derived
 * reader and never an admin (ADR-200). With the empty capability the reader must log in, see
 * `traces` and carry the tenant setting, and the row policy must show it no row.
 */
export class LangWatchQLPrivateAccessModelProbeService {
  private constructor(private readonly router: LangWatchQLRouter) {}

  static create({
    router,
  }: {
    router: LangWatchQLRouter;
  }): LangWatchQLPrivateAccessModelProbeService {
    return new LangWatchQLPrivateAccessModelProbeService(router);
  }

  /** Throws where the route cannot be resolved or the server cannot be reached to decide. */
  async probe({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<LangWatchQLAccessModelAnswer> {
    const { executor } = await this.router.resolveRoute({ tenantIds: projectIds });
    try {
      const { rows, server } = await executor.execute({
        sql: PROBE_SQL,
        tenantCapability: "",
        projectIds: [],
      });
      if (rows.length === 0) return "provisioned";
      logger.warn(
        { reason: "probe_saw_rows", projectIds, server, rows: rows.length },
        "LangWatchQL private probe: the reader saw rows, so the row policy is not in place",
      );
      return "not_provisioned";
    } catch (error) {
      if (
        !(
          error instanceof LangWatchQLUnavailableError ||
          error instanceof LangWatchQLProvisioningIncompleteError
        )
      ) {
        throw error;
      }
      logger.warn(
        {
          reason: "probe_error_swallowed",
          projectIds,
          errorClass: error.constructor.name,
          errorMessage: error.message,
          reasons: error.reasons.map((each) => each.message),
          clickhouseCode: clickhouseCodeOf(error.reasons),
        },
        "LangWatchQL private probe: the server could not serve LangWatchQL, so it answers not provisioned",
      );
      return "not_provisioned";
    }
  }
}
