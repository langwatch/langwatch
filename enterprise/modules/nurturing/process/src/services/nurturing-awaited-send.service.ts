// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";

import type { KnownTraces } from "../rules/nurturing-member-facts.rules.ts";
import {
  fireInviteAccepted,
  fireSsoAutoAdded,
} from "../rules/nurturing-membership-join-service.rules.ts";
import { fireFirstTraceIntegrated } from "../rules/nurturing-milestone-calls.rules.ts";
import type { NurturingCustomerIoSenderService } from "./nurturing-customer-io-sender.service.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import type { NurturingMemberFactsService } from "./nurturing-member-facts.service.ts";

const { reportFailure } = NurturingFailureReportService;

type AwaitedSignal = NurturingSignalOf<
  "first_trace_integrated" | "invite_accepted" | "sso_auto_added"
>;

type AwaitedSendDependencies = Readonly<{
  /** Absent where the deployment named no Customer.io key. */
  sender: NurturingCustomerIoSenderService | undefined;
  memberFacts: Pick<NurturingMemberFactsService, "tracesOfPerson">;
}>;

/** A first trace's or a join's send, awaited: a failed one gives back its claim and fails the job. */
export class NurturingAwaitedSendService {
  static create(dependencies: AwaitedSendDependencies): NurturingAwaitedSendService {
    return new NurturingAwaitedSendService(dependencies);
  }

  private constructor(private readonly dependencies: AwaitedSendDependencies) {}

  async deliver({
    signal,
    deliveredClaim,
  }: Readonly<{ signal: AwaitedSignal; deliveredClaim: string }>): Promise<void> {
    const { sender } = this.dependencies;
    if (!sender) return;
    const calls = await this.callsOf(signal);
    await sender.sendOrGiveBack({ signal, calls, keys: [deliveredClaim] });
  }

  /** A join's calls carry what the person's organizations already know of traces. */
  private async callsOf(signal: AwaitedSignal): Promise<CioBatchCall[]> {
    switch (signal.kind) {
      case "first_trace_integrated":
        return fireFirstTraceIntegrated(signal);
      case "invite_accepted":
        return fireInviteAccepted({ signal, traces: await this.tracesOrNull(signal) });
      case "sso_auto_added":
        return fireSsoAutoAdded({ signal, traces: await this.tracesOrNull(signal) });
    }
  }

  /** What the person's organizations know of traces; null when the read fails, so nothing is lost. */
  private tracesOrNull(
    person: Readonly<{ userId: string; organizationId: string }>,
  ): Promise<KnownTraces | null> {
    return this.dependencies.memberFacts.tracesOfPerson(person).catch((error: unknown) => {
      reportFailure(error);
      return null;
    });
  }
}
