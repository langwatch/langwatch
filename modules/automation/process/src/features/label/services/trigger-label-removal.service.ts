import type { TraceApi } from "@langwatch/trace-contract";

type LabelPeer = Pick<TraceApi, "findTraceLabels" | "setTraceLabels">;

/** Takes a trigger's label off a trace; reads first, so an unlabelled trace writes nothing. */
export class TriggerLabelRemovalService {
  private constructor(private readonly labels: LabelPeer) {}

  static create({ labels }: { labels: LabelPeer }): TriggerLabelRemovalService {
    return new TriggerLabelRemovalService(labels);
  }

  async removeTriggerLabel(input: {
    tenantId: string;
    traceId: string;
    triggerId: string;
    label: string;
  }): Promise<boolean> {
    const current = await this.labels.findTraceLabels({
      projectId: input.tenantId,
      traceId: input.traceId,
    });
    const held = current.some(
      ({ label, source }) => label === input.label && source === input.triggerId,
    );
    if (!held) return false;
    await this.labels.setTraceLabels({
      projectId: input.tenantId,
      traceId: input.traceId,
      source: input.triggerId,
      remove: [input.label],
    });

    return true;
  }
}
