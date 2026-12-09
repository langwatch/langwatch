// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildGovernanceTraceErasurePipeline,
  type GovernanceMarkedTraceErasure,
  type GovernanceTraceErasurePipeline,
} from "../eventing/governance-trace-erasure.pipeline.ts";
import type { OcsfPushErasureService } from "../features/ocsf/services/ocsf-push-erasure.service.ts";
import type { RollupErasureRepository } from "../repositories/rollup-erasure.repository.ts";

const OWNER = "governance";
const logger = createLogger("langwatch:governance:trace-erasure");

/**
 * Governance's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it erases
 * its OCSF events, clears the pushes it keeps of them, then records the fact trace folds as its
 * progress. A failure throws to be retried; on the last delivery it records the chunk failed.
 */
export class GovernanceTraceErasureService {
  readonly pipeline: GovernanceTraceErasurePipeline;
  #commands: EventingCommands<GovernanceTraceErasurePipeline> | undefined;

  private constructor(
    private readonly rows: Pick<RollupErasureRepository, "eraseTraces">,
    private readonly pushes: Pick<OcsfPushErasureService, "eraseTraces">,
  ) {
    this.pipeline = buildGovernanceTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({
    rows,
    pushes,
  }: {
    rows: Pick<RollupErasureRepository, "eraseTraces">;
    pushes: Pick<OcsfPushErasureService, "eraseTraces">;
  }): GovernanceTraceErasureService {
    return new GovernanceTraceErasureService(rows, pushes);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<GovernanceTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: GovernanceMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk, tracesFromMs } = marked;
    const commands = this.#senders();
    try {
      await this.rows.eraseTraces({ tenantId: projectId, traceIds });
      await this.pushes.eraseTraces({ organizationId, projectId, traceIds, tracesFromMs });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up erasing OCSF events of traces deleted forever",
      );
      await commands.recordTraceRowsEraseFailed.send({
        tenantId: projectId,
        requestId,
        organizationId,
        projectId,
        chunkIndex: chunk.index,
        traceIds,
        markedEventId,
        reason: traceErasureFailureReason(error),
      });
      return;
    }
    await commands.recordTraceRowsErased.send({
      tenantId: projectId,
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  #senders(): EventingCommands<GovernanceTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("governance_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
