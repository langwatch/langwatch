/**
 * Puts each screening's outcome on the trace its gateway call joined, in the screening prompt
 * project both keys live in (ADR-223, the gateway revision). Ids and enums only, read off the
 * screened fact, which holds no address or name. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpScreenedEventData } from "@langwatch/organization-contract";

import type { SignUpScreeningTraceChannel } from "../channels/sign-up-screening-trace.channel.ts";
import {
  signUpScreeningOutcomeSpanOf,
  wasSentToGateway,
} from "../rules/sign-up-screening-trace.rules.ts";

export class SignUpScreeningTraceService {
  static create(dependencies: {
    channel: SignUpScreeningTraceChannel;
    /** The screening prompt project; unset, the screening asks no model and records no span. */
    projectId: string | undefined;
  }): SignUpScreeningTraceService {
    return new SignUpScreeningTraceService(dependencies);
  }

  private constructor(
    private readonly dependencies: Parameters<typeof SignUpScreeningTraceService.create>[0],
  ) {}

  /** The span's ids come from the screening id, so a fact delivered twice records one span. */
  async recordOutcome({
    fact,
    recordedAt,
  }: {
    fact: SignUpScreenedEventData;
    recordedAt: number;
  }): Promise<void> {
    const { projectId, channel } = this.dependencies;
    if (!projectId || !wasSentToGateway(fact)) return;
    await channel.record(signUpScreeningOutcomeSpanOf({ fact, projectId, recordedAt }));
  }
}
