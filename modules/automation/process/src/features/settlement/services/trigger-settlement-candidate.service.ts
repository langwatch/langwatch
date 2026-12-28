import { createLogger } from "@langwatch/observability";
import {
  TraceNotFoundError,
  type TraceOutgoingMarker,
  type TraceRecord,
} from "@langwatch/trace-contract";

import {
  AutomationTraceRecordUnavailableError,
  type AutomationSettlementTraceRepository,
} from "../../../repositories/automation-settlement-read.repository.ts";
import type { SettlementNotificationCandidate } from "./trigger-settlement-email.service.ts";

const logger = createLogger("langwatch:automation:settlement-notification");

/** A match as stored: `hydrate` hides restricted content before anything is sent. */
export type ConfirmedNotificationCandidate = {
  traceId: string;
  input: string | null;
  output: string | null;
  fullTrace: TraceRecord;
};

type CandidateDeps = Readonly<{
  traces: Pick<AutomationSettlementTraceRepository, "getById" | "hideRestrictedContent">;
}>;

/** Turns confirmed matches into what a message may show of them, under the content setting. */
export class TriggerSettlementCandidateService {
  static create(deps: CandidateDeps): TriggerSettlementCandidateService {
    return new TriggerSettlementCandidateService(deps);
  }

  private constructor(private readonly deps: CandidateDeps) {}

  /** Reads each match's full record and hides what the project restricts. */
  async hydrate({
    projectId,
    candidates,
    marker,
  }: {
    projectId: string;
    candidates: readonly ConfirmedNotificationCandidate[];
    /** What the message's channel shows for hidden text. */
    marker: TraceOutgoingMarker;
  }): Promise<SettlementNotificationCandidate[]> {
    const contents = await Promise.all(
      candidates.map(async (candidate) => {
        const { traceId, input, output, fullTrace: fallback } = candidate;
        const fullTrace = await this.readTrace({ projectId, traceId, fallback });
        const { timestamps, metadata, events: trackedEvents } = fullTrace;
        return { traceId, input, output, timestamps, metadata, trackedEvents };
      }),
    );
    const readable = await this.deps.traces.hideRestrictedContent({
      projectId,
      contents,
      marker,
    });

    return readable.map(({ traceId, input, output, timestamps, metadata, trackedEvents }) => ({
      traceId,
      input: input ?? "",
      output: output ?? "",
      projectId,
      // No message shows a step, an error or an evaluation, and each may quote hidden text.
      fullTrace: {
        trace_id: traceId,
        project_id: projectId,
        timestamps,
        metadata,
        events: trackedEvents,
        spans: [],
      },
    }));
  }

  private async readTrace(input: {
    projectId: string;
    traceId: string;
    fallback: TraceRecord;
  }): Promise<TraceRecord> {
    try {
      return await this.deps.traces.getById({
        projectId: input.projectId,
        traceId: input.traceId,
      });
    } catch (error) {
      if (error instanceof TraceNotFoundError) {
        return input.fallback;
      }

      // A process that composes no full-record read still notifies. The record
      // ENRICHES a candidate the fold state already produced — it supplies the
      // metadata a custom template can interpolate and the event list a Slack
      // digest lists — so losing it costs those fields, while failing here
      // would cost the notification itself.
      if (error instanceof AutomationTraceRecordUnavailableError) {
        logger.debug(
          { projectId: input.projectId, traceId: input.traceId },
          "This process composes no full trace read; the digest continues on the settled fold state alone",
        );

        return input.fallback;
      }

      throw error;
    }
  }
}
