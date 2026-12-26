import {
  type FailedTraceErasure,
  type TraceApi,
  type TraceErasureRepeatAnswer,
  type TraceErasureRepeatInput,
  TraceErasureRequestNotFoundError,
} from "@langwatch/trace-contract";

/** What trace answers about each organization's erasure requests, and every ask it got. */
export function erasureAnswers() {
  return {
    left: new Map<string, TraceErasureRepeatAnswer>(),
    asks: [] as (TraceErasureRepeatInput & { auditRowsBefore: number })[],
    failed: new Map<string, FailedTraceErasure[]>(),
    retries: [] as (Parameters<TraceApi["retryFailedErasure"]>[0] & {
      auditRowsBefore: number;
    })[],
  };
}

export function erasurePeer({
  erasures,
  audit,
}: {
  erasures: ReturnType<typeof erasureAnswers>;
  audit: readonly unknown[];
}): Pick<TraceApi, "repeatErasures" | "findFailedErasures" | "retryFailedErasure"> {
  return {
    repeatErasures: async (input) => {
      erasures.asks.push({ ...input, auditRowsBefore: audit.length });
      const nothingLeft = { checkedTraces: 0, projects: [], requests: [], nextCursor: null };
      return erasures.left.get(input.organizationId) ?? nothingLeft;
    },
    findFailedErasures: async ({ organizationId }) => erasures.failed.get(organizationId) ?? [],
    retryFailedErasure: async (input) => {
      erasures.retries.push({ ...input, auditRowsBefore: audit.length });
      const failed = erasures.failed.get(input.organizationId) ?? [];
      const request = failed.find(({ requestId }) => requestId === input.requestId);
      if (!request) throw new TraceErasureRequestNotFoundError(input.requestId);
      const retriedChunkCount = request.projects.reduce((sum, p) => sum + p.failedChunks, 0);
      return { requestId: input.requestId, retriedChunkCount };
    },
  };
}
