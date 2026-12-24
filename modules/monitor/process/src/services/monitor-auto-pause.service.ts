import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluationMonitorErrorRateExceededEventData } from "@langwatch/evaluation-contract";
import type { MailRender } from "@langwatch/mail";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { fromDate, nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { monitorAutoPauseReason } from "../rules/monitor-auto-pause.rules.ts";
import { monitorPath } from "../rules/monitor-platform-url.rules.ts";

const logger = createLogger("langwatch:monitor:auto-pause");

type MonitorAutoPauseDeps = {
  repository: Pick<MonitorRepository, "findById" | "autoPause">;
  projects: Pick<
    ProjectApi,
    "findSummaryById" | "findOrganizationId" | "findPersonalWorkspaceOwner"
  >;
  administrators: Pick<
    AuthzApi,
    "findActiveOrganizationAdministrators" | "findClosedPersonalProjects"
  >;
  users: Pick<UserApi, "getProfiles">;
  mail: Pick<NotificationService, "sendEmail">;
  renderer: Pick<MailRender, "renderMonitorAutoPaused">;
  /** Whether the project has the page an online evaluation with a query opens on. */
  hasQueryPage: (projectId: string) => Promise<boolean>;
  /** The platform address of a project path; absent where the deployment named no public URL. */
  platformUrl?: (input: { projectSlug: string; path: string }) => string;
};

/**
 * Pauses a monitor whose recent evaluations mostly errored, from evaluation's fact, and emails
 * the organization's admins once, and a closed personal project's owner.
 * Spec: modules/monitor/specs/monitor-auto-pause.feature
 */
export class MonitorAutoPauseService {
  static create(deps: MonitorAutoPauseDeps): MonitorAutoPauseService {
    return new MonitorAutoPauseService(deps);
  }

  private constructor(private readonly deps: MonitorAutoPauseDeps) {}

  /**
   * Idempotent: only the delivery whose conditional update paused the monitor emails, so a
   * redelivered fact sends nothing. Email is best effort: a failed send is logged, not retried.
   */
  async pauseFailing(fact: EvaluationMonitorErrorRateExceededEventData): Promise<void> {
    const { repository } = this.deps;
    const key = { id: fact.monitorId, projectId: fact.projectId };
    const monitor = await repository.findById(key);
    if (!monitor?.enabled || monitor.updatedAt.getTime() !== fact.monitorRevision) return;

    const pausedAt = nowInstant();
    const applied = await repository.autoPause({
      ...key,
      revision: fromDate(monitor.updatedAt),
      pausedAt,
      reason: monitorAutoPauseReason(fact),
      cause: fact.topCause ?? null,
    });
    if (!applied) return;

    logger.warn(
      {
        projectId: fact.projectId,
        monitorId: fact.monitorId,
        runs: fact.runs,
        errors: fact.errors,
      },
      "paused a monitor whose evaluations mostly errored",
    );
    try {
      await this.notify({ monitor, pausedAt: pausedAt.epochMilliseconds, fact });
    } catch (error) {
      logger.error(
        { error, projectId: fact.projectId, monitorId: fact.monitorId },
        "a monitor paused itself, but its admins could not be emailed",
      );
    }
  }

  private async notify({
    monitor,
    pausedAt,
    fact,
  }: {
    monitor: MonitorWithEvaluator;
    pausedAt: number;
    fact: EvaluationMonitorErrorRateExceededEventData;
  }): Promise<void> {
    const { projects, administrators, users, mail, renderer, platformUrl } = this.deps;
    const [project, organizationId] = await Promise.all([
      projects.findSummaryById(fact.projectId),
      projects.findOrganizationId(fact.projectId),
    ]);
    if (!project || !organizationId || !platformUrl) {
      logger.warn(
        { projectId: fact.projectId, monitorId: fact.monitorId },
        "a monitor paused itself, but nobody can be emailed a link to it",
      );
      return;
    }

    const adminIds = await administrators.findActiveOrganizationAdministrators({ organizationId });
    const { isClosed, ownerUserId } = await this.findPrivacy({
      organizationId,
      projectId: fact.projectId,
    });
    const userIds = [...new Set([...adminIds, ...(ownerUserId ? [ownerUserId] : [])])];
    if (userIds.length === 0) return;
    const profiles = await users.getProfiles({ userIds });
    const recipients = profiles.flatMap(({ id, email, deactivatedAt }) =>
      email && !deactivatedAt ? [{ to: email, readsError: !isClosed || id === ownerUserId }] : [],
    );

    const hasPage = Boolean(monitor.query) && (await this.deps.hasQueryPage(fact.projectId));
    const path = monitorPath(hasPage ? monitor : { id: monitor.id });
    const sends = await Promise.allSettled(
      recipients.map(async ({ to, readsError }) => {
        const { subject, html } = await renderer.renderMonitorAutoPaused({
          monitorName: monitor.name,
          projectName: project.name,
          runs: fact.runs,
          errors: fact.errors,
          topError: readsError ? fact.topError : null,
          ...(readsError ? {} : { isErrorWithheld: true }),
          monitorUrl: platformUrl({ projectSlug: project.slug, path }),
        });
        await mail.sendEmail({
          to,
          subject,
          html,
          idempotencyKey: `monitor-auto-paused:${monitor.id}:${pausedAt}:${to}`,
        });
      }),
    );
    const failed = sends.filter((send) => send.status === "rejected").length;
    if (failed > 0) {
      logger.error(
        { projectId: fact.projectId, monitorId: fact.monitorId, failed },
        "some people were not emailed about a monitor that paused itself",
      );
    }
  }

  /** ADR-272: an error can quote a trace, and an email leaves no record of a look, so in a personal
   *  project only its owner reads it, and nobody where no owner who sees inside is on record. */
  private async findPrivacy({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<{ isClosed: boolean; ownerUserId: string | null }> {
    const { administrators, projects } = this.deps;
    const asked = { organizationId, projectIds: [projectId] };
    const closed = await administrators.findClosedPersonalProjects({
      ...asked,
      asker: { type: "anonymous" },
    });
    if (closed.size === 0) return { isClosed: false, ownerUserId: null };

    const workspace = await projects.findPersonalWorkspaceOwner({
      organizationId,
      scopeId: projectId,
    });
    const ownerUserId = workspace?.ownerUserId ?? null;
    if (ownerUserId === null) return { isClosed: true, ownerUserId };
    const closedToOwner = await administrators.findClosedPersonalProjects({
      ...asked,
      asker: { type: "user", id: ownerUserId },
    });
    return { isClosed: true, ownerUserId: closedToOwner.size === 0 ? ownerUserId : null };
  }
}
