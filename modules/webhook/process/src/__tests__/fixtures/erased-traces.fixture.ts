import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";

import { WebhookErasedCallerService } from "../../services/webhook-erased-caller.service.ts";

/** Trace as webhook asks it: none of a project's traces is deleted until `deleteForever`. */
export class ErasedTraces {
  readonly #deleted = new Set<string>();
  readonly api: TraceApi = createApiFixture<TraceApi>({
    findErasedTraceIds: async ({ projectId, traceIds }) =>
      traceIds.filter((traceId) => this.#deleted.has(JSON.stringify([projectId, traceId]))),
  });
  readonly erasedCallers: WebhookErasedCallerService = WebhookErasedCallerService.create({
    traces: this.api,
  });
  /** For a suite that deletes no trace, where clearing a request would be a defect. */
  readonly erasure = {
    eraseRequest: async ({ gatewayRequestId }: { gatewayRequestId: string }): Promise<void> => {
      throw new Error(`${gatewayRequestId} was cleared, though no trace was deleted`);
    },
  };

  deleteForever({ projectId, traceId }: { projectId: string; traceId: string }): void {
    this.#deleted.add(JSON.stringify([projectId, traceId]));
  }
}
