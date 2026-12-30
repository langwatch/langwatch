import type { MailRender } from "@langwatch/mail";
import type { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceErasureCompletedEventData } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type {
  TraceErasureRequestReader,
  TraceErasureRequestRecord,
} from "../repositories/trace-erasure-request.repository.ts";
import {
  erasureFailedEmailKey,
  erasureFailureStanding,
  isFirstErasureFailure,
  type TraceErasureFailure,
} from "../rules/trace-erasure-standing.rules.ts";
import { erasureRecordPath, erasureRequestLabel } from "../rules/trace-removal.rules.ts";
import { TraceErasureRequestBehindError } from "./trace-erasure-job.service.ts";

const logger = createLogger("langwatch:trace:erasure-notification");

type TraceErasureNotificationServiceDeps = {
  requests: Pick<TraceErasureRequestReader, "findById">;
  users: Pick<UserApi, "getProfiles">;
  mail: Pick<NotificationService, "sendEmail">;
  renderer: Pick<MailRender, "renderTraceErasureCompleted" | "renderTraceErasureFailed">;
  /** The deployment's public origin; absent where it named none, and then nobody gets a link. */
  publicBaseUrl?: string | undefined;
};

/** The message for a request, rendered with the parts every one of them shows. */
type ErasureEmail = (parts: {
  requestLabel: string;
  subjectUserId: string | null;
  reference: string | null;
  recordUrl: string;
}) => Promise<{ subject: string; html: string }>;

/**
 * Tells the person who filed an erasure request that it is done, or waits for a Retry (ADR-217).
 * Each is keyed, so a redelivery sends none twice. Email is best effort, as for a paused monitor:
 * a failed send is logged, not retried. Spec: modules/trace/specs/trace-removal.feature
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
    await this.emailRequester({
      record,
      idempotencyKey: `trace-erasure-completed:${requestId}`,
      render: (parts) =>
        this.deps.renderer.renderTraceErasureCompleted({ ...parts, erasedTraceCount }),
    });
  }

  /** One email for all that failed since the last Retry; none for a failure a Retry took up. */
  async notifyFailed({
    organizationId,
    failure,
  }: {
    organizationId: string;
    failure: TraceErasureFailure;
  }): Promise<void> {
    const { requestId } = failure;
    const record = await this.deps.requests.findById({ organizationId, requestId });
    const standing = record ? erasureFailureStanding({ record, failure }) : "behind";
    if (!record || standing === "behind") throw new TraceErasureRequestBehindError(requestId);
    if (standing === "settled") return;
    // Email providers differ in whether they read the key, so only one failure asks for the email.
    if (!isFirstErasureFailure({ timeline: record.timeline, failure })) return;
    await this.emailRequester({
      record,
      idempotencyKey: erasureFailedEmailKey(record),
      render: (parts) => this.deps.renderer.renderTraceErasureFailed(parts),
    });
  }

  private async emailRequester({
    record: { requestId, requestedByUserId, status, subjectUserId, reference },
    idempotencyKey,
    render,
  }: {
    record: TraceErasureRequestRecord;
    idempotencyKey: string;
    render: ErasureEmail;
  }): Promise<void> {
    const { publicBaseUrl } = this.deps;
    if (publicBaseUrl === undefined) {
      logger.warn(
        { requestId, status },
        "no erasure email was sent: no link to its record can be built",
      );
      return;
    }
    const [profile] = await this.deps.users.getProfiles({ userIds: [requestedByUserId] });
    if (!profile?.email || profile.deactivatedAt) {
      logger.info(
        { requestId, status },
        "no erasure email was sent: its requester has no live address",
      );
      return;
    }
    try {
      const { subject, html } = await render({
        requestLabel: erasureRequestLabel({ requestId }),
        subjectUserId,
        reference,
        recordUrl: `${publicBaseUrl.replace(/\/+$/, "")}${erasureRecordPath({ requestId })}`,
      });
      await this.deps.mail.sendEmail({ to: profile.email, subject, html, idempotencyKey });
    } catch (error) {
      logger.error({ error, requestId, status }, "an erasure request's requester was not emailed");
    }
  }
}
