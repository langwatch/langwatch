import type { AuthzApi } from "@langwatch/authz-contract";
import type { AutomationLimitNextStep } from "@langwatch/automation-contract";
import {
  type MailSender,
  sendAutomationLimitEmail,
  sendAutomationQueryRefusedEmail,
} from "@langwatch/mail";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { AutomationQueryRefusalNotice } from "../../../channels/automation-query-refusal-notice.channel.ts";
import type { AutomationContainmentClaimRepository } from "../../../repositories/automation-containment-claim.repository.ts";
import {
  AutomationRunawayRepository,
  type ClaimLease,
} from "../../../repositories/automation-runaway.repository.ts";

/**
 * Who a limit notice goes to: a personal project's owner, or a shared one's admins. Those
 * are named on the ORGANIZATION: the project directory bridges them and users give the addresses.
 */
type AutomationRunawayDirectories = Readonly<{
  projects: Pick<ProjectApi, "getOrganizationId" | "findById" | "findPersonalWorkspaceOwner">;
  authorization: Pick<AuthzApi, "findActiveOrganizationAdministrators" | "listUserBindings">;
  users: Pick<UserApi, "getProfiles">;
}>;

/** Which addresses this project has already asked not to hear from again. */
type AutomationRunawaySuppression = Readonly<{
  filterSuppressed(input: {
    projectId: string;
    triggerId: string;
    emails: string[];
  }): Promise<string[]>;
}>;

/**
 * Where a project's organization can go for a higher ceiling. Optional: a
 * deployment that composed no self-serve catalogue still contains a runaway
 * automation, it just names no upgrade in the mail.
 */
type AutomationNextStepResolver = Readonly<{
  resolve(projectId: string): Promise<AutomationNextStepResolution>;
}>;

/** Whether the mail can name an upgrade; `unnamed` is the normal answer for many plans. */
export type AutomationNextStepResolution =
  | { kind: "named"; nextStep: AutomationLimitNextStep }
  | { kind: "unnamed" };

/**
 * Infrastructure for Automation's runaway containment, in this process. Owns the
 * substrates that policy names (trace counts, admin roll, mailer, etc.).
 */
export class AutomationRunawayService extends AutomationRunawayRepository {
  static create(input: {
    claims: AutomationContainmentClaimRepository;
    directories: AutomationRunawayDirectories;
    suppression: AutomationRunawaySuppression;
    mailer: MailSender;
    traces: Pick<TraceApi, "countTracesInLastDay">;
    metrics: AutomationRunawayMetricsSink;
    baseHost: string;
    /** Absent on a deployment that composed no self-serve plan catalogue. */
    nextStep?: AutomationNextStepResolver | null;
    logger?: Logger;
  }): AutomationRunawayService {
    return new AutomationRunawayService(
      input,
      input.logger ?? createLogger("langwatch:automation:runaway-containment"),
    );
  }

  private constructor(
    private readonly input: {
      claims: AutomationContainmentClaimRepository;
      directories: AutomationRunawayDirectories;
      suppression: AutomationRunawaySuppression;
      mailer: MailSender;
      traces: Pick<TraceApi, "countTracesInLastDay">;
      metrics: AutomationRunawayMetricsSink;
      baseHost: string;
      nextStep?: AutomationNextStepResolver | null;
    },
    private readonly logger: Logger,
  ) {
    super();
  }

  countProjectTraces24h(projectId: string): Promise<number> {
    return this.input.traces.countTracesInLastDay({ projectId });
  }

  async notificationRecipients(input: { projectId: string; triggerId: string }): Promise<string[]> {
    const { projectId, triggerId } = input;
    const organizationId = await this.input.directories.projects.getOrganizationId(projectId);
    const workspace = await this.input.directories.projects.findPersonalWorkspaceOwner({
      organizationId,
      scopeId: projectId,
    });
    // A personal project is its owner's alone, with overseer access on too (ADR-272).
    const userIds = workspace
      ? await this.ownerInOrganization({ organizationId, ownerUserId: workspace.ownerUserId })
      : await this.input.directories.authorization.findActiveOrganizationAdministrators({
          organizationId,
        });
    const emails = await this.emailsOf(userIds);
    if (emails.length === 0) return emails;

    try {
      return await this.input.suppression.filterSuppressed({ projectId, triggerId, emails });
    } catch (error) {
      // Fall OPEN. A suppression list this process cannot read is a reason to
      // mail a recipient one message they might have muted, not a reason
      // to leave a runaway automation uncontained and nobody told.
      this.logger.warn(
        { projectId, triggerId, error: error instanceof Error ? error.message : String(error) },
        "Could not read the automation suppression list; notifying every recipient",
      );

      return emails;
    }
  }

  /** The owner, unless no owner is on record or they hold nothing in the organization any more. */
  private async ownerInOrganization({
    organizationId,
    ownerUserId,
  }: {
    organizationId: string;
    ownerUserId: string | null;
  }): Promise<string[]> {
    if (!ownerUserId) return [];
    const held = await this.input.directories.authorization.listUserBindings({
      organizationId,
      userId: ownerUserId,
    });
    return held.length > 0 ? [ownerUserId] : [];
  }

  private async emailsOf(userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const profiles = await this.input.directories.users.getProfiles({ userIds });

    return [
      ...new Set(
        profiles.flatMap((profile) =>
          profile.email && !profile.deactivatedAt ? [profile.email] : [],
        ),
      ),
    ];
  }

  sendLimitEmail(params: {
    to: string[];
    kind: "ceiling_reached" | "paused";
    automationName: string;
    projectName: string;
    dailyCeiling: number;
    skippedToday: number;
    actionUrl: string;
    nextStep?: AutomationLimitNextStep;
  }): Promise<void> {
    return sendAutomationLimitEmail({ mailer: this.input.mailer, ...params });
  }

  sendQueryRefusedEmail(
    params: Parameters<AutomationQueryRefusalNotice["sendQueryRefusedEmail"]>[0],
  ): Promise<void> {
    return sendAutomationQueryRefusedEmail({ mailer: this.input.mailer, ...params });
  }

  async findNextStep(projectId: string): Promise<AutomationLimitNextStep | undefined> {
    const resolution = await this.input.nextStep?.resolve(projectId);
    return resolution?.kind === "named" ? resolution.nextStep : undefined;
  }

  claimOnce(key: string, ttlSeconds?: number): Promise<ClaimLease | "already-claimed"> {
    return this.input.claims.claimOnce(key, ttlSeconds);
  }

  releaseClaim(lease: ClaimLease): Promise<void> {
    return this.input.claims.releaseClaim(lease);
  }

  async projectName(projectId: string): Promise<string> {
    return (await this.input.directories.projects.findById(projectId))?.name ?? "your project";
  }

  async automationUrl(input: { projectId: string; triggerId: string }): Promise<string> {
    const project = await this.input.directories.projects.findById(input.projectId);

    return `${this.input.baseHost}/${project?.slug ?? ""}/automations?drawer.open=automation&drawer.automationId=${input.triggerId}`;
  }

  onCeilingBreach(): void {
    this.input.metrics.onCeilingBreach();
  }

  onAutoPaused(reason: string): void {
    this.input.metrics.onAutoPaused(reason);
  }

  onContainmentFailed(): void {
    this.input.metrics.onContainmentFailed();
  }

  error(fields: Record<string, unknown>, message: string): void {
    this.logger.error(fields, message);
  }

  warn(fields: Record<string, unknown>, message: string): void {
    this.logger.warn(fields, message);
  }

  info(fields: Record<string, unknown>, message: string): void {
    this.logger.info(fields, message);
  }
}

/**
 * Three containment observations isolated so composition can use them without
 * satisfying the whole `AutomationRunawayRepository` port; wiring per-root decides OTLP.
 */
export abstract class AutomationRunawayMetricsSink {
  abstract onCeilingBreach(): void;
  abstract onAutoPaused(reason: string): void;
  abstract onContainmentFailed(): void;
}
