// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { ProcessStore } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import { OCSF_PUSH_PROCESS_NAME } from "../eventing/ocsf-push-delivery.process.ts";
import { clearOcsfPushUsers, OCSF_PUSH_TRACE_ID_PATHS } from "../rules/ocsf-push-erasure.rules.ts";

/**
 * Clears the person from the OCSF events the push outbox keeps of traces deleted forever
 * (ADR-217): queued, refused, and already handed over but not pruned yet. One not handed over yet
 * still reaches its endpoints, without the person in it.
 */
export class OcsfPushErasureService {
  #outbox: Pick<ProcessStore, "rewriteOutboxPayloads"> | undefined;

  private constructor(private readonly now: () => number) {}

  static create({
    now = () => nowInstant().epochMilliseconds,
  }: { now?: () => number } = {}): OcsfPushErasureService {
    return new OcsfPushErasureService(now);
  }

  /** The push pipeline's own outbox, handed over when it installs. */
  bindOutbox(outbox: Pick<ProcessStore, "rewriteOutboxPayloads">): void {
    this.#outbox = outbox;
  }

  async eraseTraces({
    organizationId,
    projectId,
    traceIds,
    tracesFromMs,
  }: {
    organizationId: string;
    projectId: string;
    traceIds: readonly string[];
    tracesFromMs?: number | undefined;
  }): Promise<void> {
    if (!this.#outbox) throw new Error(`${OCSF_PUSH_PROCESS_NAME} is not installed here`);
    const { leased } = await this.#outbox.rewriteOutboxPayloads({
      processName: OCSF_PUSH_PROCESS_NAME,
      projectId: organizationId,
      rows: {
        paths: OCSF_PUSH_TRACE_ID_PATHS,
        values: traceIds,
        writtenSince: tracesFromMs ?? 0,
      },
      rewrite: (persisted) => clearOcsfPushUsers({ persisted, projectId }),
      now: this.now(),
    });
    // A hand-over under way read its event before it was cleared, and may still pass it on.
    if (leased > 0) throw new Error("OCSF events of the traces are still being pushed");
  }
}
