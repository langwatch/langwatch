/**
 * Emails the admins of an organization that uses a model about to shut down, 14 and 3 days ahead:
 * one email a run, recorded per admin, model and day before it is sent, so nothing is told twice.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MailRender } from "@langwatch/mail";
import {
  isEmailUnconfigured,
  type NotificationService as NotificationApi,
} from "@langwatch/notification-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type {
  ModelShutdownMailRecipients,
  ModelShutdownOrganizations,
  OrganizationModelShutdownMail,
} from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { type Instant, Temporal, toDate } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import {
  mailPropsOf,
  type ModelShutdownMailDraft,
  type ProjectModelUses,
} from "../rules/model-shutdown-mail-content.rules.ts";
import {
  findDueModelShutdowns,
  findModelsShutDownOn,
  findSentNotices,
  MODEL_SHUTDOWN_NOTIFICATION_TYPE,
  type ModelShutdownNotice,
  type ModelShutdownNotification,
  type SentModelShutdownNotice,
} from "../rules/model-shutdown-mail.rules.ts";
import {
  countsOf,
  mailsFor,
  type MailPlan,
  pendingModelsOf,
  readableBy,
  type Recipient,
  stagesOn,
} from "../rules/model-shutdown-recipient.rules.ts";
import type { ModelShutdownCandidate } from "./model-shutdown-candidate.service.ts";
import type { ModelShutdownUseService } from "./model-shutdown-use.service.ts";

export const MODEL_SHUTDOWN_MAIL_FLAG = "release_model_shutdown_mail_enabled";

interface ModelShutdownMailDeps {
  readonly uses: Pick<ModelShutdownUseService, "findCandidates" | "findUses">;
  readonly featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  readonly organizations: Pick<OrganizationApi, "getProvisioningSummary">;
  readonly administrators: Pick<AuthzApi, "findActiveOrganizationAdministrators">;
  readonly users: Pick<UserApi, "getProfiles">;
  readonly notifications: Pick<
    NotificationApi,
    "create" | "getMailDelivery" | "listRecentByOrganization" | "sendEmail"
  >;
  readonly renderer: Pick<MailRender, "renderModelShutdown">;
  /** The address the links open under; without one no email is sent. */
  readonly publicBaseUrl: string | undefined;
  readonly now: () => Instant;
  readonly logger: Pick<Logger, "info" | "warn" | "error">;
}

export class ModelShutdownMailService {
  static create(
    deps: Omit<ModelShutdownMailDeps, "logger"> & Partial<Pick<ModelShutdownMailDeps, "logger">>,
  ): ModelShutdownMailService {
    return new ModelShutdownMailService({
      ...deps,
      logger: deps.logger ?? createLogger("langwatch:ops:model-shutdown-mail"),
    });
  }

  private constructor(private readonly deps: ModelShutdownMailDeps) {}

  /** One daily run: every shutdown due today in one email, each organization on its own. */
  async sendDue(): Promise<void> {
    const { publicBaseUrl, notifications } = this.deps;
    const now = this.deps.now();
    const due = findDueModelShutdowns({ today: now.toString().slice(0, 10) });
    if (due.length === 0 || !publicBaseUrl) return;
    const mail = await notifications.getMailDelivery();
    if (mail.misconfigured || isEmailUnconfigured({ mail })) return;
    const appUrl = publicBaseUrl.replace(/\/+$/, "");
    const candidates = await this.deps.uses.findCandidates({ models: due.map(modelOf) });
    for (const candidate of candidates) {
      await this.sendOrSkip({ due, candidate, now, appUrl });
    }
  }

  /** The organizations with something saved on a model that shuts down on this day. */
  async findOrganizations({
    shutdownDate,
  }: {
    shutdownDate: string;
  }): Promise<ModelShutdownOrganizations> {
    const models = findModelsShutDownOn({ date: shutdownDate });
    if (models.length === 0) return { models, organizationIds: [] };
    const candidates = await this.deps.uses.findCandidates({ models });
    return { models, organizationIds: candidates.map(({ organizationId }) => organizationId) };
  }

  /**
   * Who the daily run would email about this day if it were due now, and about how much. It reads
   * what the run reads, whatever the release flag says, and sends and records nothing.
   */
  async findRecipients({
    shutdownDate,
    organizationIds,
  }: {
    shutdownDate: string;
    organizationIds: readonly string[];
  }): Promise<ModelShutdownMailRecipients> {
    const models = findModelsShutDownOn({ date: shutdownDate });
    const organizations: OrganizationModelShutdownMail[] = [];
    const unread: string[] = [];
    if (models.length === 0 || organizationIds.length === 0) return { organizations, unread };
    const now = this.deps.now();
    for (const candidate of await this.deps.uses.findCandidates({ models })) {
      const { organizationId } = candidate;
      if (!organizationIds.includes(organizationId)) continue;
      try {
        const admins = await this.recipientsOf({ organizationId });
        const plan = await this.planFor({ candidate, models, now, admins });
        if (plan.uses.length === 0) continue;
        const [isReleased, sent] = await Promise.all([
          this.isReleasedFor({ organizationId }),
          this.sentNoticesOf({ organizationId, before: startOf(shutdownDate) }),
        ]);
        const sentStages = stagesOn({ date: shutdownDate, sent });
        organizations.push({ organizationId, isReleased, sentStages, ...countsOf(plan) });
      } catch (error) {
        this.deps.logger.warn(
          { error, organizationId, shutdownDate },
          "could not read who a model shutdown mail would go to",
        );
        unread.push(organizationId);
      }
    }
    return { organizations, unread };
  }

  private isReleasedFor({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.deps.featureFlags.isEnabled(MODEL_SHUTDOWN_MAIL_FLAG, {
      kind: "organization",
      organizationId,
    });
  }

  /** What each admin was told since 30 days before this moment, per model and day. */
  private async sentNoticesOf({
    organizationId,
    before,
  }: {
    organizationId: string;
    before: Instant;
  }): Promise<SentModelShutdownNotice[]> {
    const notifications = await this.deps.notifications.listRecentByOrganization({
      organizationId,
      since: toDate(before.subtract({ hours: 24 * 30 })),
    });
    return findSentNotices({ notifications });
  }

  private async planFor({
    candidate,
    models,
    now,
    admins,
  }: {
    candidate: ModelShutdownCandidate;
    models: readonly string[];
    now: Instant;
    admins: readonly Recipient[];
  }): Promise<MailPlan> {
    const until = now.epochMilliseconds;
    const uses = await this.deps.uses.findUses({ candidate, models, until });
    const recipients = admins
      .map((recipient) => ({ ...recipient, uses: readableBy({ recipient, uses }) }))
      .filter((recipient) => recipient.uses.length > 0);
    return { uses, admins, recipients };
  }

  /** One organization that cannot be read is logged; the run goes on and the next day retries. */
  private async sendOrSkip(input: {
    due: readonly ModelShutdownNotice[];
    candidate: ModelShutdownCandidate;
    now: Instant;
    appUrl: string;
  }): Promise<void> {
    const { organizationId } = input.candidate;
    try {
      if (await this.isReleasedFor({ organizationId })) await this.sendTo(input);
    } catch (error) {
      this.deps.logger.warn(
        { error, organizationId },
        "model shutdown mail skipped an organization",
      );
    }
  }

  private async sendTo({
    due,
    candidate,
    now,
    appUrl,
  }: {
    due: readonly ModelShutdownNotice[];
    candidate: ModelShutdownCandidate;
    now: Instant;
    appUrl: string;
  }): Promise<void> {
    const { organizationId } = candidate;
    const [admins, sent] = await Promise.all([
      this.recipientsOf({ organizationId }),
      this.sentNoticesOf({ organizationId, before: now }),
    ]);
    const inUse = due.filter(({ model }) => candidate.models.includes(model));
    const models = pendingModelsOf({ admins, due: inUse, sent });
    if (models.length === 0) return;

    const { recipients } = await this.planFor({ candidate, models, now, admins });
    const mails = mailsFor({ recipients, due: inUse, sent });
    if (mails.length === 0) return;

    const { name, slug } = await this.deps.organizations.getProvisioningSummary(organizationId);
    const metadata: ModelShutdownNotification = {
      type: MODEL_SHUTDOWN_NOTIFICATION_TYPE,
      recipients: mails.map(({ userId, due: notices }) => ({ userId, notices: [...notices] })),
    };
    const { id: notificationId } = await this.deps.notifications.create({
      organizationId,
      metadata,
      sentAt: toDate(now),
    });
    const sends = await Promise.allSettled(
      mails.map(({ email, uses, due: notices, sent: told }) =>
        this.sendOne({
          email,
          uses,
          draft: { organizationName: name || slug, appUrl, due: notices, sent: told },
          notificationId,
        }),
      ),
    );
    const failures = sends.flatMap((send) => (send.status === "rejected" ? [send.reason] : []));
    const facts = {
      organizationId,
      models: [...new Set(mails.flatMap((mail) => mail.due.map(({ model }) => model)))],
      sent: sends.length - failures.length,
      failed: failures.length,
    };
    if (failures.length > 0) {
      this.deps.logger.error(
        { ...facts, error: failures[0] },
        "some admins were not emailed about a model shutdown",
      );
    } else this.deps.logger.info(facts, "emailed the admins about a model shutdown");
  }

  private async sendOne({
    email,
    uses,
    draft,
    notificationId,
  }: {
    email: string;
    uses: readonly ProjectModelUses[];
    draft: ModelShutdownMailDraft;
    notificationId: string;
  }): Promise<void> {
    const { subject, html } = await this.deps.renderer.renderModelShutdown(
      mailPropsOf({ draft, uses }),
    );
    await this.deps.notifications.sendEmail({
      to: email,
      subject,
      html,
      idempotencyKey: `model-shutdown:${notificationId}:${email}`,
    });
  }

  private async recipientsOf({ organizationId }: { organizationId: string }): Promise<Recipient[]> {
    const adminIds = await this.deps.administrators.findActiveOrganizationAdministrators({
      organizationId,
    });
    if (adminIds.length === 0) return [];
    const profiles = await this.deps.users.getProfiles({ userIds: [...adminIds] });
    return profiles.flatMap(({ id, email, deactivatedAt }) =>
      email && !deactivatedAt ? [{ userId: id, email }] : [],
    );
  }
}

const startOf = (date: string): Instant => Temporal.Instant.from(`${date}T00:00:00Z`);

const modelOf = ({ model }: { model: string }): string => model;
