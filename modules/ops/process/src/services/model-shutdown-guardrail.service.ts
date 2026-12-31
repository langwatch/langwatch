/**
 * Which guardrails a virtual key runs. Such a check leaves no run behind, so an attached guardrail
 * counts as used without one.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { GatewayApi } from "@langwatch/gateway-contract";

export interface ModelShutdownGuardrailPeers {
  readonly gateway: Pick<GatewayApi, "findAttachedGuardrails">;
}

type EvaluatorPlace = Readonly<{ projectId: string; evaluatorId?: string | null }>;
type IsOnVirtualKey = (monitor: EvaluatorPlace) => boolean;

export class ModelShutdownGuardrailService {
  static create(peers: ModelShutdownGuardrailPeers): ModelShutdownGuardrailService {
    return new ModelShutdownGuardrailService(peers);
  }

  private constructor(private readonly peers: ModelShutdownGuardrailPeers) {}

  /** Tells which of these guardrail monitors a working virtual key runs, by their evaluators. */
  async readAttached({
    guardrails,
  }: {
    guardrails: readonly EvaluatorPlace[];
  }): Promise<IsOnVirtualKey> {
    const evaluatorIds = [...new Set(guardrails.flatMap(({ evaluatorId }) => evaluatorId ?? []))];
    if (evaluatorIds.length === 0) return () => false;
    const attached = await this.peers.gateway.findAttachedGuardrails({ evaluatorIds });
    return ({ projectId, evaluatorId }) =>
      attached.some(
        (guardrail) =>
          guardrail.usesMonitor &&
          guardrail.projectId === projectId &&
          guardrail.evaluatorId === evaluatorId,
      );
  }
}
