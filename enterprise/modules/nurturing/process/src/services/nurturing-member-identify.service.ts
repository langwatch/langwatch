// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  CioBatchCall,
  CioPersonTraits,
  NurturingSignal,
} from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { DELIVERED_WINDOW_SECONDS } from "../rules/nurturing-delivered-window.rules.ts";
import { firstSessionMemberTraits } from "../rules/nurturing-member-facts.rules.ts";
import { fireUsesCodingAgent } from "../rules/nurturing-product-interest-service.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import { NurturingHoldUnreadError, type NurturingService } from "./nurturing.service.ts";

const { reportFailure } = NurturingFailureReportService;

/** Well under Customer.io's 500KB per batch: one member's identify is a few hundred bytes. */
const MEMBER_BATCH_SIZE = 100;

/** The same traits for each of these people. */
export type MemberBatch = Readonly<{
  userIds: readonly string[];
  traits: Partial<CioPersonTraits>;
}>;

type MemberIdentifyDependencies = Readonly<{
  claims: NurturingClaimRepository;
  customerIo: Pick<NurturingService, "batch" | "batchOrThrow" | "openUserIds">;
}>;

/** Tells an organization's members their traits, in bounded batches or once per person. */
export class NurturingMemberIdentifyService {
  static create(dependencies: MemberIdentifyDependencies): NurturingMemberIdentifyService {
    return new NurturingMemberIdentifyService(dependencies);
  }

  private constructor(private readonly dependencies: MemberIdentifyDependencies) {}

  /** One request per batch, one after the other, so a large organization never opens a burst. */
  inBatches({ userIds, traits }: MemberBatch): void {
    const { customerIo } = this.dependencies;
    void (async () => {
      for (let start = 0; start < userIds.length; start += MEMBER_BATCH_SIZE) {
        const batch = userIds.slice(start, start + MEMBER_BATCH_SIZE);
        await customerIo.batch(batch.map((userId) => ({ type: "identify", userId, traits })));
      }
    })().catch(reportFailure);
  }

  /**
   * A coding-agent organization's members each get uses_coding_agent once, claimed per person
   * so a redelivery or a second organization of theirs does not send it again in the window.
   * The first session's own traits go first: a member's claim that throws must not strand them.
   */
  async codingAgentMembers(signal: NurturingSignal): Promise<void> {
    if (signal.kind !== "coding_agent_first_session") return;
    const { claims, customerIo } = this.dependencies;
    const members = new Set(signal.memberUserIds);
    this.inBatches({
      // The admin's first session is already in fireCodingOrApp.
      userIds: [...members].filter((userId) => userId !== signal.userId),
      traits: firstSessionMemberTraits(signal),
    });
    // A held member is skipped: the Accept reads uses_coding_agent from the coding milestones.
    const open = await customerIo.openUserIds({
      userIds: [...members],
      path: "identify uses_coding_agent",
    });
    for (const userId of open) {
      const claimKey = `nurturing:uses_coding_agent:${userId}`;
      if (!(await claims.claim(claimKey, DELIVERED_WINDOW_SECONDS))) continue;
      // Sent at once, so a later member's claim failing never strands one already claimed.
      this.sendOnce({ calls: fireUsesCodingAgent({ userId }), claimKey });
    }
  }

  /** A one-time send dropped by an unread hold gives its claim back, so a later fact sends it. */
  sendOnce({ calls, claimKey }: { calls: CioBatchCall[]; claimKey: string }): void {
    void this.dependencies.customerIo
      .batchOrThrow(calls)
      .catch(async (error: unknown) => {
        if (!(error instanceof NurturingHoldUnreadError)) return reportFailure(error);
        await NurturingClaimReleaseService.create(this.dependencies.claims).releasedAll([claimKey]);
      })
      .catch(reportFailure);
  }
}
