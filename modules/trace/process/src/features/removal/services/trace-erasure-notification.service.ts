import type { MailRender } from "@langwatch/mail";
import type { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceErasureCompletedEventData } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { TraceErasureRequestRepository } from "../repositories/trace-erasure-request.repository.ts";
import { erasureRecordPath, erasureRequestLabel } from "../rules/trace-removal.rules.ts";
import { TraceErasureRequestBehindError } from "./trace-erasure-job.service.ts";

const logger = createLogger("langwatch:trace:erasure-notification");

type TraceErasureNotificationServiceDeps = {
  requests: Pick<TraceErasureRequestRepository, "findById">;
  users: Pick<UserApi, "getProfiles">;
  mail: Pick<NotificationService, "sendEmail">;
  renderer: Pick<MailRender, "renderTraceErasureCompleted">;
  /** The deployment's public origin; absent where it named none, and then nobody gets a link. */
  publicBaseUrl?: string | undefined;
};

/**
 * Tells the person who filed an erasure request that it is done (ADR-217). Sent once per request:
 * the delivery is keyed by the request. Email is best effort, as for a paused monitor: a failed
 * send is logged, not retried. Spec: modules/trace/specs/trace-removal.feature
 */
export class TraceErasureNotificationService {
  private constructor(private readonly deps: TraceErasureNotificationServiceDeps) {}

  static create(deps: TraceErasureNotificationServiceDeps): TraceErasureNotificationService {
    return new TraceErasureNotificationService(deps);
  }

  async notifyRequester({
    organizationId,
    completed,
  }: {
    organizationId: string;
    completed: TraceErasureCompletedEventData;
  }): Promise<void> {
    const { requestId, erasedTraceCount } = completed;
    const record = await this.deps.requests.findById({ organizationId, requestId });
    if (!record) throw new TraceErasureRequestBehindError(requestId);
    const { publicBaseUrl } = this.deps;
    if (publicBaseUrl === undefined) {
      logger.warn(
        { requestId },
        "an erasure request is done, but no link to its record can be built",
      );
      return;
    }
    const [profile] = await this.deps.users.getProfiles({ userIds: [record.requestedByUserId] });
    if (!profile?.email || profile.deactivatedAt) {
      logger.info(
        { requestId },
        "an erasure request is done, but its requester has no live address",
      );
      return;
    }
    try {
      const { subject, html } = await this.deps.renderer.renderTraceErasureCompleted({
        requestLabel: erasureRequestLabel({ requestId }),
        erasedTraceCount,
        subjectUserId: record.subjectUserId,
        reference: record.reference,
        recordUrl: `${publicBaseUrl.replace(/\/+$/, "")}${erasureRecordPath({ requestId })}`,
      });
      await this.deps.mail.sendEmail({
        to: profile.email,
        subject,
        html,
        idempotencyKey: `trace-erasure-completed:${requestId}`,
      });
    } catch (error) {
      logger.error(
        { error, requestId },
        "an erasure request is done, but its requester was not emailed",
      );
    }
  }
}
