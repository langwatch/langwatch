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
import type {
  ModelShutdownMailRecipients,
  ModelShutdownOrganizations,
  OrganizationModelShutdownMail,
} from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { type Instant, toDate } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import {
  type DueModelShutdown,
  findDueModelShutdowns,
  findModelsShutDownOn,
  findSentStages,
  MODEL_USE_LIST_PATHS,
  MODEL_SHUTDOWN_NOTIFICATION_TYPE,
  type ModelShutdownMailStage,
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
type RecipientUses = Recipient & Readonly<{ uses: readonly ProjectModelUses[] }>;
/** What an email about these models would name in an organization, and who would get it. */
type MailPlan = Readonly<{
  uses: readonly ProjectModelUses[];
  admins: readonly Recipient[];
  recipients: readonly RecipientUses[];
}>;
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
        const plan = await this.planFor({ candidate, models, now });
        if (plan.uses.length === 0) continue;
        const [isReleased, sentStages] = await Promise.all([
          this.isReleasedFor({ organizationId }),
          this.sentStagesOf({ organizationId, date: shutdownDate, now }),
        ]);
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

  /** The emails about this day the organization already got. */
  private async sentStagesOf({
    organizationId,
    date,
    now,
  }: {
    organizationId: string;
    date: string;
    now: Instant;
  }): Promise<ModelShutdownMailStage[]> {
    const notifications = await this.deps.notifications.listRecentByOrganization({
      organizationId,
      since: toDate(now.subtract({ hours: 24 * 30 })),
    });
    return findSentStages({ date, notifications });
  }

  private async planFor({
    candidate,
    models,
    now,
  }: {
    candidate: ModelShutdownCandidate;
    models: readonly string[];
    now: Instant;
  }): Promise<MailPlan> {
    const until = now.epochMilliseconds;
    const uses = await this.deps.uses.findUses({ candidate, models, until });
    if (uses.length === 0) return { uses, admins: [], recipients: [] };
    const admins = await this.recipientsOf({ organizationId: candidate.organizationId });
    const recipients = admins
      .map((recipient) => ({ ...recipient, uses: readableBy({ recipient, uses }) }))
      .filter((recipient) => recipient.uses.length > 0);
    return { uses, admins, recipients };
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
      if (await this.isReleasedFor({ organizationId })) await this.sendTo(input);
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
    const sent = await this.sentStagesOf({ organizationId, date, now });
    if (sent.includes(stage)) return;

    const { recipients } = await this.planFor({ candidate, models: modelIds, now });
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
    recipient: RecipientUses;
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

/** How much an email plan holds, with no name or address in it. */
function countsOf({
  uses,
  admins,
  recipients,
}: MailPlan): Omit<OrganizationModelShutdownMail, "organizationId" | "isReleased" | "sentStages"> {
  const named = uses.flatMap((project) => project.named);
  const countOf = (kind: ModelUseKind) => named.filter((use) => use.kind === kind).length;
  return {
    admins: admins.length,
    recipients: recipients.length,
    projects: uses.length,
    defaultModels: uses.flatMap(({ defaults }) => defaults).length,
    onlineEvaluations: countOf("onlineEvaluations"),
    workflows: countOf("workflows"),
    prompts: countOf("prompts"),
    evaluators: countOf("evaluators"),
  };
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
      const count = own.length - linked.length;
      const url = `${draft.appUrl}/${project.slug}${MODEL_USE_LIST_PATHS[kind]}`;
      return { shown: linked, ...(count > 0 ? { more: { count, url } } : {}) };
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
