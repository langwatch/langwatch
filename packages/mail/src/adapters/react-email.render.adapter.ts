import { MailRender } from "../mail-render.ts";
import {
  type DigestTracesWeekProps,
  renderDigestTracesWeekEmail,
} from "../templates/digest-traces-week.tsx";
import { type DigestWeekProps, renderDigestWeekEmail } from "../templates/digest-week.tsx";
import {
  renderJoinRequestExpiredEmail,
  renderJoinRequestReminderEmail,
} from "../templates/join-request-emails.tsx";
import {
  type ModelShutdownEmailProps,
  renderModelShutdownEmail,
} from "../templates/model-shutdown-email.tsx";
import {
  type MonitorAutoPausedEmailProps,
  renderMonitorAutoPausedEmail,
} from "../templates/monitor-auto-paused-email.tsx";
import {
  type MonitorQueryRefusedEmailProps,
  renderMonitorQueryRefusedEmail,
} from "../templates/monitor-query-refused-email.tsx";
import {
  type PlatformOperatorChangeEmailProps,
  renderPlatformOperatorChangeEmail,
} from "../templates/platform-operator-change-email.tsx";
import {
  renderStaffAccessNoticeEmail,
  type StaffAccessNoticeEmailProps,
} from "../templates/staff-access-notice-email.tsx";
import {
  renderTraceErasureCompletedEmail,
  type TraceErasureCompletedEmailProps,
} from "../templates/trace-erasure-completed-email.tsx";
import {
  renderTraceErasureFailedEmail,
  type TraceErasureFailedEmailProps,
} from "../templates/trace-erasure-failed-email.tsx";
import {
  renderTriggerDigestEmail,
  type TriggerDigestMail,
} from "../templates/trigger-digest-email.tsx";
import {
  renderUpgradeAlertEmail,
  type UpgradeAlertEmailProps,
} from "../templates/upgrade-alert-email.tsx";

/**
 * The only place react-email is evaluated on backend; composition boundary
 * enforced by frontend-boundary tests to keep React off send-only processes.
 */
export class ReactEmailMailRenderer extends MailRender {
  static create(): ReactEmailMailRenderer {
    return new ReactEmailMailRenderer();
  }

  private constructor() {
    super();
  }

  renderTriggerDigest(input: TriggerDigestMail): Promise<string> {
    return renderTriggerDigestEmail(input);
  }

  renderJoinRequestReminder(input: {
    organizationName: string;
    requesterName: string;
    membersSettingsUrl: string;
  }): Promise<string> {
    return renderJoinRequestReminderEmail(input);
  }

  renderJoinRequestExpiry(input: { organizationName: string }): Promise<string> {
    return renderJoinRequestExpiredEmail(input);
  }

  renderUpgradeAlert(input: UpgradeAlertEmailProps): Promise<{ subject: string; html: string }> {
    return renderUpgradeAlertEmail(input);
  }

  renderMonitorAutoPaused(
    input: MonitorAutoPausedEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderMonitorAutoPausedEmail(input);
  }

  renderMonitorQueryRefused(
    input: MonitorQueryRefusedEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderMonitorQueryRefusedEmail(input);
  }

  renderModelShutdown(input: ModelShutdownEmailProps): Promise<{ subject: string; html: string }> {
    return renderModelShutdownEmail(input);
  }

  renderTraceErasureCompleted(
    input: TraceErasureCompletedEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderTraceErasureCompletedEmail(input);
  }

  renderTraceErasureFailed(
    input: TraceErasureFailedEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderTraceErasureFailedEmail(input);
  }

  renderStaffAccessNotice(
    input: StaffAccessNoticeEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderStaffAccessNoticeEmail(input);
  }

  renderPlatformOperatorChange(
    input: PlatformOperatorChangeEmailProps,
  ): Promise<{ subject: string; html: string }> {
    return renderPlatformOperatorChangeEmail(input);
  }

  renderDigestWeek(input: DigestWeekProps): Promise<{ subject: string; html: string }> {
    return renderDigestWeekEmail(input);
  }

  renderDigestTracesWeek(input: DigestTracesWeekProps): Promise<{ subject: string; html: string }> {
    return renderDigestTracesWeekEmail(input);
  }
}
