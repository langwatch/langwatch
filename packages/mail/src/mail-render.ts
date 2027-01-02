import type { DigestTracesWeekProps } from "./templates/digest-traces-week.tsx";
import type { DigestWeekProps } from "./templates/digest-week.tsx";
import type { ModelShutdownEmailProps } from "./templates/model-shutdown-email.tsx";
import type { MonitorAutoPausedEmailProps } from "./templates/monitor-auto-paused-email.tsx";
import type { MonitorQueryRefusedEmailProps } from "./templates/monitor-query-refused-email.tsx";
import type { PlatformOperatorChangeEmailProps } from "./templates/platform-operator-change-email.tsx";
import type { StaffAccessNoticeEmailProps } from "./templates/staff-access-notice-email.tsx";
import type { TraceErasureCompletedEmailProps } from "./templates/trace-erasure-completed-email.tsx";
import type { TraceErasureFailedEmailProps } from "./templates/trace-erasure-failed-email.tsx";
import type { TriggerDigestMail } from "./templates/trigger-digest-email.tsx";
import type { UpgradeAlertEmailProps } from "./templates/upgrade-alert-email.tsx";

/**
 * The messages a backend process asks to render. Abstract class
 * allows type-safe dependency injection with test substitution, keeping react-email
 * off worker boot graphs.
 */
export abstract class MailRender {
  /**
   * The digest an automation sends when its author wrote no template of their
   * own — which is most automations.
   */
  abstract renderTriggerDigest(input: TriggerDigestMail): Promise<string>;

  /** The one nudge sent to admins on the seventh day a join request waits. */
  abstract renderJoinRequestReminder(input: {
    organizationName: string;
    requesterName: string;
    membersSettingsUrl: string;
  }): Promise<string>;

  /** The quiet notice a requester gets when nobody answered in two weeks. */
  abstract renderJoinRequestExpiry(input: { organizationName: string }): Promise<string>;

  /** What went wrong with an upgrade, sent to each of the installation's platform operators. */
  abstract renderUpgradeAlert(
    input: UpgradeAlertEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** An online evaluation that paused itself, sent to each of its organization's admins. */
  abstract renderMonitorAutoPaused(
    input: MonitorAutoPausedEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** An online evaluation the privacy settings stopped, sent to its organization's admins. */
  abstract renderMonitorQueryRefused(
    input: MonitorQueryRefusedEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** A model the organization uses shuts down soon, sent to each of its admins. */
  abstract renderModelShutdown(
    input: ModelShutdownEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** A GDPR erasure request whose traces are all erased, sent to the person who filed it. */
  abstract renderTraceErasureCompleted(
    input: TraceErasureCompletedEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** A GDPR erasure request that waits for a Retry, sent to the person who filed it. */
  abstract renderTraceErasureFailed(
    input: TraceErasureFailedEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** What one platform operator did with staff access, sent to each of the other operators. */
  abstract renderStaffAccessNotice(
    input: StaffAccessNoticeEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** Someone was given or lost the platform-operator role, sent to every operator. */
  abstract renderPlatformOperatorChange(
    input: PlatformOperatorChangeEmailProps,
  ): Promise<{ subject: string; html: string }>;

  /** A person's weekly digest of one organisation: its feed rows, capped. */
  abstract renderDigestWeek(input: DigestWeekProps): Promise<{ subject: string; html: string }>;

  /** The weekly digest's version A (ADR-004): one project's week in numbers. */
  abstract renderDigestTracesWeek(
    input: DigestTracesWeekProps,
  ): Promise<{ subject: string; html: string }>;
}
