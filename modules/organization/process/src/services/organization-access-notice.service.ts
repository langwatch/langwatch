import { describeSignInIdp } from "@langwatch/identity-contract";
import type { Logger } from "@langwatch/observability";
import type { SeatApprovalPath, TeamAccessRequestOutcome } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";

import type { AccessNoticeMailChannel } from "../channels/access-notice-mail.channel.ts";
import type { AccessNoticePushChannel } from "../channels/access-notice-push.channel.ts";
import type {
  AccessNoticeKind,
  AccessNoticeRow,
  OrganizationAccessNoticeRepository,
} from "../repositories/organization-access-notice.repository.ts";

/** Someone told about seat requests: an active administrator or a Billing member. */
export type AccessNoticeRecipient = Readonly<{ userId: string; email: string }>;

/** How the seat request mail words the approval; `seat_free` when a seat is free already. */
export type AccessNoticeApproval =
  | Readonly<{ kind: "seat_free" }>
  | Readonly<{
      kind: "stripe_seats";
      seatPrice: Extract<SeatApprovalPath, { kind: "stripe_seats" }>["seatPrice"];
    }>
  | Readonly<{ kind: "upgrade_plan" | "contact_sales" | "upgrade_licence" }>;

/** The reads a notice is composed from, all organization's own or its peers'. */
export interface AccessNoticeContext {
  recipients(input: { organizationId: string }): Promise<AccessNoticeRecipient[]>;
  /** Who can add a member to a team: the active administrators, never Billing-only members. */
  teamAccessRecipients(input: { organizationId: string }): Promise<AccessNoticeRecipient[]>;
  organizationName(input: { organizationId: string }): Promise<string>;
  approval(input: { organizationId: string }): Promise<AccessNoticeApproval>;
  /** The live project a push is recorded on; none when the organization has no project yet. */
  findPushTenants(input: { organizationId: string }): Promise<string[]>;
}

type Dependencies = Readonly<{
  notices: OrganizationAccessNoticeRepository;
  mail: AccessNoticeMailChannel;
  push: AccessNoticePushChannel;
  context: AccessNoticeContext;
  /** The Users page's People tab, or null when no public origin is set to link from. */
  requestsUrl: string | null;
  /** Where LangWatch opens for the person who asked, or null with no public origin. */
  appUrl: string | null;
  now: () => number;
  newId: () => string;
  logger: Logger;
  /** Waits between reads of another request's send in flight; a real timer by default. */
  pause?: (ms: number) => Promise<void>;
}>;

/** One notice as a caller records it. */
type NoticeInput = Readonly<{
  organizationId: string;
  kind: AccessNoticeKind;
  email: string;
  name: string | null;
  idp: string | null;
  idpRefused: boolean;
  /** A seat request left the person with no access, rather than view-only access. */
  heldWithoutAccess?: boolean;
  /** A Lite Member pressed Request access, and what they were trying to do. */
  askedFor?: { reason: string | null };
  /** The seat request the notice is about; a member's own ask is also pushed in-app. */
  seatRequestId?: string;
  /** A team access ask from a project link the member could not open. */
  projectSlug?: string | null;
}>;

/** What one mailing reached: anyone at all, and every recipient. */
type Delivery = Readonly<{ reached: boolean; complete: boolean }>;

const NOT_REACHED: Delivery = { reached: false, complete: false };

/** How a notice's mail went; `claimedElsewhere` when another request is sending it now. */
type Mailing = Readonly<{ recorded: boolean; mailed: boolean; claimedElsewhere: boolean }>;

/** How long a second ask waits for another ask's send in flight to settle: about 5 seconds. */
const IN_FLIGHT_POLLS = 20;
const IN_FLIGHT_POLL_MS = 250;

/** A team access send claimed longer ago than this and never delivered died midway: retry it. */
const IN_FLIGHT_LEASE_MS = 2 * 60 * 1000;

/** Where an administrator's push opens: the People tab, where seat requests are answered. */
const SEAT_REQUESTS_PATH = "/settings/directory?tab=people";

/** Where the person who asked lands once answered. */
const APP_HOME_PATH = "/";

/**
 * Today's delivered ask answers a repeat; one asked from a project link that ask did not name says
 * so. It compares the slug as asked, so a live slug and an unknown one answer alike.
 */
function alreadyTold({
  today,
  requestedSlug,
}: {
  today: AccessNoticeRow;
  requestedSlug: string | null;
}): "already_sent" | "already_sent_without_project" {
  const namedElsewhere = requestedSlug !== null && today.projectSlug !== requestedSlug;
  return namedElsewhere ? "already_sent_without_project" : "already_sent";
}

/** The UTC day a notice counts toward, YYYY-MM-DD. */
function dayKeyOf(at: number): string {
  return Temporal.Instant.fromEpochMilliseconds(at).toString().slice(0, 10);
}

/**
 * The mail behind seat requests and refused sign-ins (ruling R5): each person's notice is mailed at
 * once, and the same person is noticed at most once a day per kind.
 */
export class OrganizationAccessNoticeService {
  static create(dependencies: Dependencies): OrganizationAccessNoticeService {
    return new OrganizationAccessNoticeService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /** Records one notice and mails it at once; a repeat the same day records and mails nothing. */
  async record(input: NoticeInput): Promise<{ recorded: boolean; mailed: boolean }> {
    const { recorded, mailed } = await this.deliver(input);
    return { recorded, mailed };
  }

  /**
   * A member asks to be added to a team: every administrator is mailed at once. The ask counts as
   * told only once each was reached, so a later ask mails only the ones that were not. A second
   * ask while another is still sending waits for that send's answer, and says `pending` if not.
   */
  async recordTeamAccessRequest(input: {
    organizationId: string;
    email: string;
    name: string | null;
    /** The project link the member could not open; absent when they are on no team. */
    projectSlug?: string | null;
    /** The slug as the member asked for it, named or not; `projectSlug` when absent. */
    requestedSlug?: string | null;
  }): Promise<TeamAccessRequestOutcome> {
    const requestedSlug =
      input.requestedSlug === undefined ? (input.projectSlug ?? null) : input.requestedSlug;
    const notice: NoticeInput = {
      organizationId: input.organizationId,
      email: input.email,
      name: input.name,
      kind: "team_access",
      idp: null,
      idpRefused: false,
      projectSlug: input.projectSlug ?? null,
    };
    for (let poll = 0; poll <= IN_FLIGHT_POLLS; poll++) {
      const reclaimBefore = this.dependencies.now() - IN_FLIGHT_LEASE_MS;
      const mailing = await this.deliver(notice, reclaimBefore);
      if (mailing.recorded && !mailing.claimedElsewhere) {
        return { outcome: mailing.mailed ? "sent" : "not_delivered" };
      }
      const [today] = await this.dependencies.notices.findForDay({
        organizationId: input.organizationId,
        kind: "team_access",
        email: input.email,
        dayKey: dayKeyOf(this.dependencies.now()),
      });
      if (today && today.deliveredAt !== null) {
        return { outcome: alreadyTold({ today, requestedSlug }) };
      }
      if (poll < IN_FLIGHT_POLLS) await this.pause(IN_FLIGHT_POLL_MS);
    }
    return { outcome: "pending" };
  }

  /**
   * Records the notice, claims it and mails it; a claim held by another request sends nothing.
   * With `reclaimBefore`, a claim older than it that never delivered is taken over.
   */
  private async deliver(input: NoticeInput, reclaimBefore?: number): Promise<Mailing> {
    const { notices, now, newId, logger } = this.dependencies;
    const at = now();
    // A member's own ask is pushed first, so it goes even when the notice cannot be recorded or
    // today's was already mailed; the push dedupes on its own key.
    if (input.askedFor && input.seatRequestId) {
      await this.pushAsked({
        organizationId: input.organizationId,
        who: input.name ?? input.email,
        dayKey: dayKeyOf(at),
        seatRequestId: input.seatRequestId,
        reason: input.askedFor.reason,
      });
    }
    const [notice] = await notices.record({
      id: newId(),
      organizationId: input.organizationId,
      kind: input.kind,
      email: input.email,
      name: input.name,
      idp: input.idp,
      idpRefused: input.idpRefused,
      dayKey: dayKeyOf(at),
      at,
      projectSlug: input.projectSlug ?? null,
      ...(reclaimBefore === undefined ? {} : { reclaimBefore }),
    });
    if (!notice) return { recorded: false, mailed: false, claimedElsewhere: false };

    const [claimed] = await notices.markMailed({
      ids: [notice.id],
      at,
      ...(reclaimBefore === undefined ? {} : { reclaimBefore }),
    });
    if (!claimed) return { recorded: true, mailed: false, claimedElsewhere: true };
    const delivery = await this.mailOne({
      notice,
      heldWithoutAccess: input.heldWithoutAccess ?? true,
      askedFor: input.askedFor ?? null,
      projectSlug: input.projectSlug ?? null,
    }).catch((error: unknown) => {
      logger.warn(
        { organizationId: notice.organizationId, kind: notice.kind, error },
        "access notice could not be composed",
      );
      return NOT_REACHED;
    });
    // A seat request stands once anyone was told; a team access ask once every administrator was.
    const settled = notice.kind === "team_access" ? delivery.complete : delivery.reached;
    if (!settled) {
      await notices.releaseMailed({ id: notice.id });
      return { recorded: true, mailed: delivery.reached, claimedElsewhere: false };
    }
    await notices.markDelivered({ id: notice.id, at: now() }).catch((error: unknown) => {
      logger.warn({ organizationId: notice.organizationId, error }, "delivery mark failed");
    });
    return { recorded: true, mailed: true, claimedElsewhere: false };
  }

  private pause(ms: number): Promise<void> {
    if (this.dependencies.pause) return this.dependencies.pause(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Notices about refused sign-ins the organization recorded today, both kinds together. */
  refusedSignInsToday({ organizationId }: { organizationId: string }): Promise<number> {
    return this.dependencies.notices.countRefusedForDay({
      organizationId,
      dayKey: dayKeyOf(this.dependencies.now()),
    });
  }

  /**
   * The answer to the person who asked, mailed once per answer; throws when it could not go.
   * `openedAt` names the opening answered, so a reopened request's next answer is its own.
   */
  async mailAnswer(input: {
    organizationId: string;
    seatRequestId: string;
    openedAt: number;
    email: string;
    outcome: "approved" | "declined";
  }): Promise<void> {
    const { context, mail, appUrl, now } = this.dependencies;
    await mail.sendSeatRequestAnswered({
      recipientEmail: input.email,
      organizationName: await context.organizationName({ organizationId: input.organizationId }),
      outcome: input.outcome,
      appUrl,
      idempotencyKey: `seat-request-answer:${input.seatRequestId}:${input.openedAt}:${input.outcome}:${dayKeyOf(now())}`,
    });
  }

  /** The in-app answer to the person who asked, pushed once per answer; never throws. */
  async pushAnswer(input: {
    organizationId: string;
    seatRequestId: string;
    openedAt: number;
    userId: string;
    outcome: "approved" | "declined";
  }): Promise<void> {
    const { context, push, logger } = this.dependencies;
    const { organizationId, seatRequestId, openedAt, outcome } = input;
    try {
      const projectId = await this.pushTenantOf({ organizationId });
      if (!projectId) return;
      const organizationName = await context.organizationName({ organizationId });
      await push.push({
        userId: input.userId,
        organizationId,
        projectId,
        idempotencyKey: `seat-request-answer-push:${seatRequestId}:${openedAt}:${outcome}`,
        topic: `seat-request:${seatRequestId}`,
        title: `Your seat request was ${outcome}`,
        body:
          outcome === "approved"
            ? `You have a full seat in ${organizationName}.`
            : `An admin of ${organizationName} declined it.`,
        url: APP_HOME_PATH,
      });
    } catch (error: unknown) {
      logger.warn({ organizationId, error }, "could not push the seat request answer");
    }
  }

  /** Pushes a member's own ask to everyone the mail goes to; a failed push is only logged. */
  private async pushAsked({
    organizationId,
    who,
    dayKey,
    seatRequestId,
    reason,
  }: {
    organizationId: string;
    who: string;
    dayKey: string;
    seatRequestId: string;
    reason: string | null;
  }): Promise<void> {
    const { context, push, logger } = this.dependencies;
    const projectId = await this.pushTenantOf({ organizationId }).catch((error: unknown) => {
      logger.warn({ organizationId, error }, "seat request push found no project to record on");
      return undefined;
    });
    if (!projectId) return;
    const recipients = await context.recipients({ organizationId }).catch((error: unknown) => {
      logger.warn({ organizationId, error }, "seat request push found no recipients");
      return [];
    });
    const outcomes = await Promise.allSettled(
      recipients.map((recipient) =>
        push.push({
          userId: recipient.userId,
          organizationId,
          projectId,
          idempotencyKey: `seat-request-push:${seatRequestId}:${recipient.userId}:${dayKey}`,
          topic: `seat-request:${seatRequestId}`,
          title: `${who} asked for a full seat`,
          body: reason ? `To ${reason}` : `${who} asked for a full seat.`,
          url: SEAT_REQUESTS_PATH,
        }),
      ),
    );
    const failed = outcomes.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      logger.warn(
        { organizationId, failed, of: recipients.length },
        "some seat request pushes failed",
      );
    }
  }

  /**
   * Notification records a push on a project, whose retention and purge then cover it. With
   * no project yet there is nothing to record it on, so no push goes.
   */
  private async pushTenantOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<string | undefined> {
    const [projectId] = await this.dependencies.context.findPushTenants({ organizationId });
    if (!projectId) {
      this.dependencies.logger.warn(
        { organizationId },
        "no project to record a seat request push on",
      );
    }
    return projectId;
  }

  private async mailOne({
    notice,
    heldWithoutAccess,
    askedFor,
    projectSlug,
  }: {
    notice: AccessNoticeRow;
    heldWithoutAccess: boolean;
    askedFor: { reason: string | null } | null;
    projectSlug: string | null;
  }): Promise<Delivery> {
    const { context, mail, requestsUrl } = this.dependencies;
    const { organizationId } = notice;
    const [recipients, organizationName] = await Promise.all([
      notice.kind === "team_access"
        ? context.teamAccessRecipients({ organizationId })
        : context.recipients({ organizationId }),
      context.organizationName({ organizationId }),
    ]);
    const idpName = describeSignInIdp(notice.idp) ?? null;
    const approval =
      notice.kind === "seat_request" ? await context.approval({ organizationId }) : null;
    const unmailed = recipients.filter(({ userId }) => !notice.mailedToUserIds.includes(userId));
    return this.fanOut({
      organizationId,
      what: notice.kind,
      alreadyMailed: recipients.length - unmailed.length,
      sends: unmailed.map(async (recipient) => {
        const envelope = {
          recipientEmail: recipient.email,
          organizationName,
          personName: notice.name,
          personEmail: notice.email,
          idempotencyKey: `access-notice:${notice.id}:${recipient.userId}`,
        };
        if (notice.kind === "team_access") {
          await mail.sendTeamAccessRequest({ ...envelope, projectSlug, requestsUrl });
        } else if (approval) {
          await mail.sendSeatRequest({
            ...envelope,
            heldWithoutAccess,
            askedFor,
            idpRefused: notice.idpRefused ? { idpName } : null,
            approval,
            requestsUrl,
          });
        } else {
          await mail.sendIdpRefused({ ...envelope, idpName });
        }
        await this.recordRecipient({ notice, userId: recipient.userId });
      }),
    });
  }

  /** Remembers a recipient the mail reached; a failed write is only logged, the mail went. */
  private async recordRecipient({
    notice,
    userId,
  }: {
    notice: AccessNoticeRow;
    userId: string;
  }): Promise<void> {
    await this.dependencies.notices
      .markRecipientMailed({ id: notice.id, userId })
      .catch((error: unknown) => {
        this.dependencies.logger.warn(
          { organizationId: notice.organizationId, kind: notice.kind, error },
          "could not record an access notice recipient",
        );
      });
  }

  /**
   * Sends to every recipient; one bouncing address does not silence the rest. Answers whether any
   * send went and whether all did; nobody to mail reaches nobody, so a later arrival retries it.
   * Recipients an earlier send already reached count as reached.
   */
  private async fanOut({
    organizationId,
    what,
    alreadyMailed,
    sends,
  }: {
    organizationId: string;
    what: string;
    alreadyMailed: number;
    sends: Promise<unknown>[];
  }): Promise<Delivery> {
    if (sends.length === 0 && alreadyMailed > 0) return { reached: true, complete: true };
    if (sends.length === 0) {
      this.dependencies.logger.warn(
        { organizationId, what },
        "an access notice has no one to mail",
      );
      return NOT_REACHED;
    }
    const outcomes = await Promise.allSettled(sends);
    const failed = outcomes.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      this.dependencies.logger.warn(
        { organizationId, what, failed, of: sends.length },
        "some access notices could not be mailed",
      );
    }
    return { reached: alreadyMailed > 0 || failed < sends.length, complete: failed === 0 };
  }
}
