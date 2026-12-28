// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";

import { CustomerIoCallError } from "../channels/customer-io.channel.ts";
import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { pickOncePerPersonClaim } from "../rules/nurturing-delivery-debounce.rules.ts";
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
      claims: Pick<NurturingClaimRepository, "release" | "confirm">;
      customerIo: NurturingService;
    }>,
  ) {}

  /**
   * A once-per-person signal is awaited: a failed send gives back both claims and fails the
   * delivery, so its job retries; a permanent refusal fails it only when a release failed. Its
   * claim is short while sending, so a lost release lapses; a sent one is held for good.
   * Every other signal is fire-and-forget.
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
    const onceClaim = pickOncePerPersonClaim(signal);
    if (!onceClaim) return this.send(calls);
    const { claims, customerIo } = this.dependencies;
    try {
      await customerIo.batchOrThrow(calls);
    } catch (error) {
      const release = NurturingClaimReleaseService.create(claims);
      const keys = [deliveredClaim, onceClaim.claimKey];
      if (!isPermanentRefusal(error)) return release.rethrowAfterReleasing({ error, keys });
      await release.releasedAllOrThrow({ error, keys });
      nurturingLogger.warn(
        { error, kind: signal.kind, tenantId: signal.tenantId },
        "Customer.io permanently refused a once-per-person send; it is not retried",
      );
      return;
    }
    // Outside the try: a failed confirm must not give back the claim of a send that went.
    await claims.confirm(onceClaim.claimKey, onceClaim.seconds);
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
