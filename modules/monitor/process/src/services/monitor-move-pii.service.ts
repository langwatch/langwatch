import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MonitorQueryMoveNote } from "@langwatch/monitor-contract";

export type PiiMoveNote = Extract<MonitorQueryMoveNote, `pii_${string}`>;

type Privacy = Pick<
  DataPrivacyApi,
  "getPiiCheckTerms" | "getPiiEvaluationAccess" | "isPiiCheckLeftOn"
>;

/**
 * Whether the move leaves PII detection on: on Cloud where its organization keeps it, self-hosted
 * where the server can run it. An answer that cannot be read throws, and the monitor waits.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
export class MonitorMovePiiService {
  static create(privacy: Privacy): MonitorMovePiiService {
    return new MonitorMovePiiService(privacy);
  }

  private constructor(private readonly privacy: Privacy) {}

  async stepOf({ projectId }: { projectId: string }): Promise<readonly PiiMoveNote[]> {
    if (await this.privacy.isPiiCheckLeftOn({ projectId })) return ["pii_left_on"];
    const { terms } = await this.privacy.getPiiCheckTerms({ projectId });
    // "licensed" is every self-hosted server, with or without the licence and the model.
    return terms.kind === "licensed" ? this.selfHostedStepOf({ projectId }) : ["pii_switched_off"];
  }

  private async selfHostedStepOf(input: { projectId: string }): Promise<readonly PiiMoveNote[]> {
    const { kind } = await this.privacy.getPiiEvaluationAccess(input);
    if (kind === "available") return ["pii_left_on"];
    if (kind === "not_configured") return ["pii_switched_off", "pii_model_missing"];
    if (kind === "plan_required") return ["pii_switched_off", "pii_licence_missing"];
    throw new Error("could not read whether this server can run PII detection");
  }
}
