import type {
  CioBatchCall,
  CioEventName,
  CioOrgTraits,
  CioPersonTraits,
} from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { CustomerIoChannel } from "../channels/customer-io.channel.ts";
import { personUserIdsOf, withPersonEmails } from "../rules/nurturing-person-email.rules.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import type { NurturingHeldBackService } from "./nurturing-held-back.service.ts";

const { reportFailure } = NurturingFailureReportService;
const logger = createLogger("langwatch:nurturing:hold");

type TrackInput = Readonly<{
  userId: string;
  event: CioEventName;
  properties?: Record<string, unknown>;
  messageId?: string;
}>;

/**
 * Every person call passes here: one waiting on sign-up review is dropped (ADR-223), the rest
 * gain the person's email or are dropped (withPersonEmails). A failed address read sends
 * nothing; only OrThrow variants reject. Identifies go first: batch order is not promised.
 */
export class NurturingService {
  private readonly channel: CustomerIoChannel;
  /** The address has one home: read fresh from the user module, one query per send. */
  private readonly users: Pick<UserApi, "getProfiles">;
  private readonly holds: Pick<OrganizationApi, "findHeldSignUps"> | undefined;
  private readonly heldMarks: Pick<NurturingHeldBackService, "markPerson"> | undefined;

  private constructor({
    channel,
    users,
    holds,
    heldMarks,
  }: Parameters<typeof NurturingService.create>[0]) {
    this.channel = channel;
    this.users = users;
    this.holds = holds;
    this.heldMarks = heldMarks;
  }

  static create({
    channel,
    users,
    holds,
    heldMarks,
  }: {
    channel: CustomerIoChannel;
    users: Pick<UserApi, "getProfiles">;
    /** Absent where nothing is gated, as in a test of the calls themselves. */
    holds?: Pick<OrganizationApi, "findHeldSignUps">;
    /** Remembers who was held, for the Accept that follows. */
    heldMarks?: Pick<NurturingHeldBackService, "markPerson">;
  }): NurturingService {
    return new NurturingService({ channel, users, holds, heldMarks });
  }

  /** The gate as it stands once `userId` is accepted: everyone else stays held. */
  static createAccepting({
    channel,
    users,
    holds,
    userId,
  }: {
    channel: CustomerIoChannel;
    users: Pick<UserApi, "getProfiles">;
    holds: Pick<OrganizationApi, "findHeldSignUps">;
    userId: string;
  }): NurturingService {
    const others = {
      findHeldSignUps: async (input: { userIds: string[] }) =>
        (await holds.findHeldSignUps(input)).filter((heldId) => heldId !== userId),
    };
    return new NurturingService({ channel, users, holds: others });
  }

  /** Asked before a one-off send takes its claim, so a held one is not recorded as sent. */
  async isHeld({ userId }: { userId: string }): Promise<boolean> {
    return (await this.openUserIds({ userIds: [userId] })).length === 0;
  }

  /**
   * As isHeld, but a failed hold read rejects and marks nothing, so the delivery retries. Only for
   * a job that gives its claim back on a throw: signed_up, joins and claimed calls.
   */
  async isHeldOrThrow({ userId }: { userId: string }): Promise<boolean> {
    try {
      return (await this.heldAmong([userId])).has(userId);
    } catch (error) {
      logger.error(
        { error },
        "the sign-up hold could not be read: nothing is sent for this person and the delivery is retried",
      );
      throw error;
    }
  }

  /** Which of these people are not held. */
  async openUserIds({ userIds }: { userIds: readonly string[] }): Promise<string[]> {
    const open = await this.withoutHeld(userIds.map((userId) => ({ userId })));
    return open.map(({ userId }) => userId);
  }

  async identifyUser({
    userId,
    traits,
  }: {
    userId: string;
    traits: Partial<CioPersonTraits>;
  }): Promise<void> {
    const [call] = await this.withEmailsOrNone([{ type: "identify", userId, traits }]);
    if (call?.type === "identify") {
      await this.channel.identifyUser({ userId: call.userId, traits: call.traits });
    }
  }

  async trackEvent(input: TrackInput): Promise<void> {
    const calls = await this.withEmailsOrNone([{ type: "track", ...input }]);
    if (calls.length > 0) await this.sendIdentifiesFirst({ calls, orThrow: false });
  }

  /** As trackEvent, but rejects when Customer.io did not take the track. */
  async trackEventOrThrow(input: TrackInput): Promise<void> {
    const calls = await this.withEmails([{ type: "track", ...input }]);
    if (calls.length > 0) await this.sendIdentifiesFirst({ calls, orThrow: true });
  }

  async groupUser({
    userId,
    groupId,
    traits,
  }: {
    userId: string;
    groupId: string;
    traits?: Partial<CioOrgTraits>;
  }): Promise<void> {
    const open = await this.withoutHeld([{ userId }]);
    if (open.length > 0) await this.channel.groupUser({ userId, groupId, traits });
  }

  /** The channel's trait update, for a person who is not held. */
  async updatePersonOrThrow(
    input: Parameters<CustomerIoChannel["updatePersonOrThrow"]>[0],
  ): Promise<void> {
    const open = await this.withoutHeld([input]);
    if (open.length > 0) await this.channel.updatePersonOrThrow(input);
  }

  async batch(calls: CioBatchCall[]): Promise<void> {
    const sent = await this.withEmailsOrNone(calls);
    if (sent.length > 0) await this.sendIdentifiesFirst({ calls: sent, orThrow: false });
  }

  /** As batch, but rejects when Customer.io did not take the batch. */
  async batchOrThrow(calls: CioBatchCall[]): Promise<void> {
    const sent = await this.withEmails(calls);
    if (sent.length > 0) await this.sendIdentifiesFirst({ calls: sent, orThrow: true });
  }

  /**
   * Sends the identifies as their own batch and waits for it, then the rest. If the identifies
   * are not taken, the rest is not sent: a track must not create the profile without its email.
   * orThrow rejects on that failure; otherwise it is reported and the rest is dropped.
   */
  private async sendIdentifiesFirst({
    calls,
    orThrow,
  }: {
    calls: CioBatchCall[];
    orThrow: boolean;
  }): Promise<void> {
    const identifies = calls.filter((call) => call.type === "identify");
    const rest = calls.filter((call) => call.type !== "identify");
    if (identifies.length === 0) {
      await this.sendBatch({ calls: rest, orThrow });
      return;
    }
    try {
      await this.channel.batchOrThrow(identifies);
    } catch (error) {
      if (orThrow) throw error;
      reportFailure(error);
      return;
    }
    if (rest.length > 0) await this.sendBatch({ calls: rest, orThrow });
  }

  private sendBatch({
    calls,
    orThrow,
  }: {
    calls: CioBatchCall[];
    orThrow: boolean;
  }): Promise<void> {
    return orThrow ? this.channel.batchOrThrow(calls) : this.channel.batch(calls);
  }

  /** As withEmails, but a failed read is reported and sends nothing, as the channel's posts do. */
  private withEmailsOrNone(calls: readonly CioBatchCall[]): Promise<CioBatchCall[]> {
    return this.withEmails(calls).catch((error: unknown) => {
      reportFailure(error);
      return [];
    });
  }

  /** Fails open: a user with no profile is worse than a held one with one. */
  private async withoutHeld<Call extends Readonly<{ userId: string }>>(
    calls: readonly Call[],
  ): Promise<Call[]> {
    if (!this.holds || calls.length === 0) return [...calls];
    try {
      const held = await this.heldAmong([...new Set(calls.map((call) => call.userId))]);
      return calls.filter((call) => !held.has(call.userId));
    } catch (error) {
      reportFailure(error);
      return [...calls];
    }
  }

  /** Rejects when the hold cannot be read; the held are marked for the Accept. */
  private async heldAmong(userIds: readonly string[]): Promise<Set<string>> {
    if (!this.holds) return new Set();
    const held = new Set(await this.holds.findHeldSignUps({ userIds: [...userIds] }));
    await this.markHeld([...held]);
    return held;
  }

  /** A mark that fails is reported: the hold still stands. */
  private async markHeld(userIds: readonly string[]): Promise<void> {
    await Promise.all(
      userIds.map(async (userId) => {
        try {
          await this.heldMarks?.markPerson({ userId });
        } catch (error) {
          reportFailure(error);
        }
      }),
    );
  }

  private async withEmails(all: readonly CioBatchCall[]): Promise<CioBatchCall[]> {
    // A channel without a key sends nothing, so nothing is read for it.
    if (!this.channel.isEnabled()) return [...all];
    const calls = await this.withoutHeld(all);
    const userIds = personUserIdsOf(calls);
    if (userIds.length === 0) return calls;
    const profiles = await this.users.getProfiles({ userIds });
    const emails = new Map(
      profiles.flatMap((profile) => (profile.email ? [[profile.id, profile.email] as const] : [])),
    );
    return withPersonEmails({ calls, emails });
  }
}
