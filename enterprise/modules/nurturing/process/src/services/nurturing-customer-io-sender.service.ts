// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";

import { CustomerIoCallError } from "../channels/customer-io.channel.ts";
import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { pickOncePerPersonClaimKey } from "../rules/nurturing-delivery-debounce.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

const { reportFailure } = NurturingFailureReportService;
const nurturingLogger = createLogger("langwatch:nurturing");

/** A 4xx other than a timeout or a rate limit: the same call is refused however often it goes. */
function isPermanentRefusal(error: unknown): boolean {
  if (!(error instanceof CustomerIoCallError) || error.status === undefined) return false;
  const { status } = error;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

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
   * A once-per-person signal is awaited: a failed send gives back both claims and fails the
   * delivery, so its job retries. A permanent refusal gives them back without failing, so a later
   * fact sends it and no job retries in vain. A sent one keeps them. Every other signal is
   * fire-and-forget.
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
    const onceClaim = pickOncePerPersonClaimKey(signal);
    if (!onceClaim) return this.send(calls);
    const { claims, customerIo } = this.dependencies;
    await customerIo.batchOrThrow(calls).catch(async (error: unknown) => {
      const release = NurturingClaimReleaseService.create(claims);
      const keys = [deliveredClaim, onceClaim];
      if (!isPermanentRefusal(error)) return release.rethrowAfterReleasing({ error, keys });
      const unreleased = await release.releasedAll(keys);
      nurturingLogger.warn(
        { error, unreleased, kind: signal.kind, tenantId: signal.tenantId },
        "Customer.io permanently refused a once-per-person send; it is not retried",
      );
    });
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
