// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignal } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { oncePerPersonClaimKeyOf } from "../rules/nurturing-delivery-debounce.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

const { reportFailure } = NurturingFailureReportService;

/** Runs a rule's decision against the configured Customer.io sink, one call at a time. */
export class NurturingCustomerIoSenderService {
  static create(
    dependencies: NurturingCustomerIoSenderService["dependencies"],
  ): NurturingCustomerIoSenderService {
    return new NurturingCustomerIoSenderService(dependencies);
  }

  private constructor(
    private readonly dependencies: Readonly<{
      claims: Pick<NurturingClaimRepository, "release">;
      customerIo: NurturingService;
    }>,
  ) {}

  /**
   * A once-per-person signal is awaited: a refused send gives back both claims and fails the
   * delivery, so its job retries. A sent one keeps them. Every other signal is fire-and-forget.
   */
  async sendRoute({
    signal,
    calls,
    deliveredClaim,
  }: Readonly<{
    signal: NurturingSignal;
    calls: CioBatchCall[];
    deliveredClaim: string;
  }>): Promise<void> {
    const onceClaim = oncePerPersonClaimKeyOf(signal);
    if (!onceClaim) return this.send(calls);
    const { claims, customerIo } = this.dependencies;
    await customerIo.batchOrThrow(calls).catch((error: unknown) =>
      NurturingClaimReleaseService.create(claims).rethrowAfterReleasing({
        error,
        keys: [deliveredClaim, onceClaim],
      }),
    );
  }

  send(calls: CioBatchCall[]): void {
    for (const call of calls) {
      switch (call.type) {
        case "identify":
          void this.dependencies.customerIo
            .identifyUser({ userId: call.userId, traits: call.traits })
            .catch(reportFailure);
          break;
        case "track":
          void this.dependencies.customerIo.trackEvent(call).catch(reportFailure);
          break;
        case "group":
          void this.dependencies.customerIo
            .groupUser({ userId: call.userId, groupId: call.groupId, traits: call.traits })
            .catch(reportFailure);
          break;
      }
    }
  }
}
