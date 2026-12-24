/**
 * Sends a scoped LangWatchQL read to the unjoined and floored twins it allows, and as written
 * while a twin is not readable yet (analytics ADR-005, ADR-006, ADR-012).
 * @see specs/lwql/dedup-floor.feature @see modules/analytics/specs/lwql-unused-join.feature
 */
import {
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import type {
  LangWatchQLExecutionRequest,
  LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
} from "../repositories/langwatch-ql-executor.repository.ts";
import type { LangWatchQLQueryBlock } from "../rules/langwatch-ql-validation-shape.rules.ts";
import { floorLangWatchQLDedup } from "../rules/lwql-dedup-floor.rules.ts";
import { isUnreachableServerRefusal } from "../rules/lwql-unreachable-server.rules.ts";
import { skipUnusedLangWatchQLJoins } from "../rules/lwql-unused-join.rules.ts";
import type { LangWatchQLKeyedFloorGate } from "../rules/lwql-view-dedup-shape.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";

const logger = createLogger("langwatch:analytics:lwql");

/**
 * A twin not provisioned yet (rolling deploy) answers as the whole-history view would: missing
 * (unavailable), or created before its grant landed (provisioning incomplete). A refusal a retry
 * clears, a pushed key map catching up or a server not answering, is no missing twin.
 */
function isTwinNotReady(
  error: unknown,
): error is LangWatchQLUnavailableError | LangWatchQLProvisioningIncompleteError {
  const isDeploymentGap =
    error instanceof LangWatchQLUnavailableError ||
    error instanceof LangWatchQLProvisioningIncompleteError;
  if (!isDeploymentGap || error.retryable) return false;
  return !isUnreachableServerRefusal(error);
}

type FlooredReadInput = {
  executor: LangWatchQLExecutorRepository;
  request: LangWatchQLExecutionRequest;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
  /** The keyed floors the run reads: the release flags on for every project it reads. */
  keyedFloor?: LangWatchQLKeyedFloorGate;
};

/** One floored read, and its fallback, for every LangWatchQL statement the app sends. */
export class LangWatchQLFlooredReadService {
  static create(): LangWatchQLFlooredReadService {
    return new LangWatchQLFlooredReadService();
  }

  private constructor() {}

  /**
   * Runs `request` with each view whose join it never reads sent to its unjoined twin, and each
   * bounded read of a floorable view to its floored one. Its SQL must already be scoped: the scope
   * reads the views by name, and the floor reads its bound.
   */
  async execute({
    blocks = [],
    ...read
  }: FlooredReadInput & {
    /** The validator's walk of the statement before it was scoped; absent, every join stays. */
    blocks?: readonly LangWatchQLQueryBlock[];
  }): Promise<LangWatchQLExecutionResult> {
    const { request, database, views } = read;
    const unjoined = skipUnusedLangWatchQLJoins({ sql: request.sql, database, views, blocks });
    if (unjoined === request.sql) return this.executeFloored(read);
    return this.executeFloored({ ...read, request: { ...request, sql: unjoined } }).catch(
      (error: unknown) => {
        if (!isTwinNotReady(error)) throw error;
        logger.warn(
          { refusal: error.code },
          "LangWatchQL unjoined view not readable yet; sent the statement with its join",
        );
        return this.executeFloored(read);
      },
    );
  }

  private async executeFloored({
    executor,
    request,
    database,
    views,
    keyedFloor = false,
  }: FlooredReadInput): Promise<LangWatchQLExecutionResult> {
    const floored = floorLangWatchQLDedup({ sql: request.sql, database, views, keyedFloor });
    if (floored === request.sql) return executor.execute(request);
    return executor.execute({ ...request, sql: floored }).catch((error: unknown) => {
      if (!isTwinNotReady(error)) throw error;
      logger.warn(
        { refusal: error.code },
        "LangWatchQL floored view not readable yet; sent the statement as written",
      );
      return executor.execute(request);
    });
  }
}
