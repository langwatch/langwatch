/**
 * Emails the admins of each organization that still uses a model about to shut down, 14 days and
 * 3 days before the day. Each email is recorded before it is sent, so it never goes out twice.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MailRender, ModelShutdownEmailProps } from "@langwatch/mail";
import { modelShutdownWordsOf } from "@langwatch/model-provider-contract";
import {
  isEmailUnconfigured,
  type NotificationService as NotificationApi,
} from "@langwatch/notification-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { type Instant, toDate } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import {
  type DueModelShutdown,
  findDueModelShutdowns,
  findSentStages,
  MODEL_SHUTDOWN_NOTIFICATION_TYPE,
  type ModelShutdownNotification,
  type ModelUseKind,
  shutdownModelOf,
} from "../rules/model-shutdown-mail.rules.ts";
import type {
  ModelShutdownCandidate,
  ModelShutdownUseService,
  NamedModelUse,
  ProjectModelUses,
} from "./model-shutdown-use.service.ts";

export const MODEL_SHUTDOWN_MAIL_FLAG = "release_model_shutdown_mail_enabled";

/** Names shown per line before the rest is counted, and projects before the rest is only named. */
const NAMES_SHOWN = 5;
const PROJECTS_SHOWN = 20;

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

type Recipient = Readonly<{ userId: string; email: string }>;
type MailDraft = Omit<ModelShutdownEmailProps, "projects" | "moreProjects" | "modelProvidersUrl">;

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

  /** One daily run: every shutdown an email is due for today, each organization on its own. */
  async sendDue(): Promise<void> {
    const { publicBaseUrl, notifications } = this.deps;
    const now = this.deps.now();
    const due = findDueModelShutdowns({ today: now.toString().slice(0, 10) });
    if (due.length === 0 || !publicBaseUrl) return;
    const mail = await notifications.getMailDelivery();
    if (mail.misconfigured || isEmailUnconfigured({ mail })) return;
    const appUrl = publicBaseUrl.replace(/\/+$/, "");
    for (const shutdown of due) {
      const candidates = await this.deps.uses.findCandidates({ models: shutdown.modelIds });
      for (const candidate of candidates) {
        await this.sendOrSkip({ shutdown, candidate, now, appUrl });
      }
    }
  }

  /** One organization that cannot be read is logged; the run goes on and the next day retries. */
  private async sendOrSkip(input: {
    shutdown: DueModelShutdown;
    candidate: ModelShutdownCandidate;
    now: Instant;
    appUrl: string;
  }): Promise<void> {
    const { organizationId } = input.candidate;
    try {
      const isReleased = await this.deps.featureFlags.isEnabled(MODEL_SHUTDOWN_MAIL_FLAG, {
        kind: "organization",
        organizationId,
      });
      if (isReleased) await this.sendTo(input);
    } catch (error) {
      this.deps.logger.warn(
        { error, organizationId, shutdownDate: input.shutdown.date },
        "model shutdown mail skipped an organization",
      );
    }
  }

  private async sendTo({
    shutdown,
    candidate,
    now,
    appUrl,
  }: {
    shutdown: DueModelShutdown;
    candidate: ModelShutdownCandidate;
    now: Instant;
    appUrl: string;
  }): Promise<void> {
    const { organizationId } = candidate;
    const { date, stage, modelIds } = shutdown;
    const sent = findSentStages({
      date,
      notifications: await this.deps.notifications.listRecentByOrganization({
        organizationId,
        since: toDate(now.subtract({ hours: 24 * 30 })),
      }),
    });
    if (sent.includes(stage)) return;

    const uses = await this.deps.uses.findUses({
      candidate,
      models: modelIds,
      until: now.epochMilliseconds,
    });
    if (uses.length === 0) return;
    const recipients = (await this.recipientsOf({ organizationId }))
      .map((recipient) => ({ ...recipient, uses: readableBy({ recipient, uses }) }))
      .filter((recipient) => recipient.uses.length > 0);
    if (recipients.length === 0) return;

    const { name } = await this.deps.organizations.getProvisioningSummary(organizationId);
    const draft = { organizationName: name, isReminder: sent.length > 0, appUrl };
    const metadata: ModelShutdownNotification = {
      type: MODEL_SHUTDOWN_NOTIFICATION_TYPE,
      shutdownDate: date,
      stage,
    };
    await this.deps.notifications.create({ organizationId, metadata, sentAt: toDate(now) });
    const sends = await Promise.allSettled(
      recipients.map((recipient) => this.sendOne({ recipient, draft, shutdown, organizationId })),
    );
    const failures = sends.flatMap((send) => (send.status === "rejected" ? [send.reason] : []));
    const facts = {
      organizationId,
      shutdownDate: date,
      stage,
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
    recipient: { email, uses },
    draft,
    shutdown,
    organizationId,
  }: {
    recipient: Recipient & Readonly<{ uses: readonly ProjectModelUses[] }>;
    draft: Omit<MailDraft, "day" | "models">;
    shutdown: DueModelShutdown;
    organizationId: string;
  }): Promise<void> {
    const { subject, html } = await this.deps.renderer.renderModelShutdown(
      mailPropsOf({ draft, uses, date: shutdown.date }),
    );
    await this.deps.notifications.sendEmail({
      to: email,
      subject,
      html,
      idempotencyKey: `model-shutdown:${organizationId}:${shutdown.date}:${shutdown.stage}:${email}`,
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

/** Somebody's personal project is named to its owner only (ADR-272). */
function readableBy({
  recipient,
  uses,
}: {
  recipient: Recipient;
  uses: readonly ProjectModelUses[];
}): ProjectModelUses[] {
  return uses.filter(
    ({ project }) => !project.isPersonal || project.ownerUserId === recipient.userId,
  );
}

function mailPropsOf({
  draft,
  uses,
  date,
}: {
  draft: Omit<MailDraft, "day" | "models">;
  uses: readonly ProjectModelUses[];
  date: string;
}): ModelShutdownEmailProps {
  const used = uses.flatMap(({ named, defaults }) => [...named, ...defaults]);
  const wordsOf = (modelId: string) => modelShutdownWordsOf({ modelId, date });
  const models = [...new Set(used.map(({ model }) => shutdownModelOf(model)))]
    .map(wordsOf)
    .toSorted((a, b) => a.model.localeCompare(b.model));
  const shown = uses.slice(0, PROJECTS_SHOWN);
  const projects = shown.map(({ project, named, defaults }) => {
    const lineOf = (kind: ModelUseKind) => {
      const own = named.filter((use) => use.kind === kind);
      const linked = own.slice(0, NAMES_SHOWN).map(({ name, model, path }: NamedModelUse) => ({
        name,
        model: wordsOf(model).model,
        url: `${draft.appUrl}/${project.slug}${path}`,
      }));
      return { shown: linked, more: own.length - linked.length };
    };
    return {
      name: project.name,
      defaults: defaults.map((use) => ({ ...use, model: wordsOf(use.model).model })),
      onlineEvaluations: lineOf("onlineEvaluations"),
      workflows: lineOf("workflows"),
      prompts: lineOf("prompts"),
      evaluators: lineOf("evaluators"),
    };
  });
  const hasDefault = uses.some(({ defaults }) => defaults.length > 0);
  return {
    ...draft,
    day: modelShutdownWordsOf({ modelId: "", date }).day,
    models: models.map(({ model, provider }) => ({ name: model, provider })),
    projects,
    moreProjects: uses.slice(PROJECTS_SHOWN).map(({ project: { name, slug } }) => ({
      name,
      url: `${draft.appUrl}/${slug}`,
    })),
    ...(hasDefault ? { modelProvidersUrl: `${draft.appUrl}/settings/model-providers` } : {}),
  };
}
