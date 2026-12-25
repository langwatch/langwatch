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
import { pathOf } from "../rules/nurturing-call-path.rules.ts";
import { personUserIdsOf, withPersonEmails } from "../rules/nurturing-person-email.rules.ts";
import { NurturingFailureReportService } from "./nurturing-failure-report.service.ts";
import type { NurturingHeldBackService } from "./nurturing-held-back.service.ts";

const { reportFailure } = NurturingFailureReportService;
/** Ids, the send's shape and an error class only: a database error can print its query. */
type HoldLogger = Readonly<{
  error(payload: Readonly<Record<string, unknown>>, message: string): void;
}>;

/** Single reads tried after a failed read of several, before the rest are read one by one. */
const HOLD_PROBE_READS = 3;

/** Who is held among some people, and whose hold could not be read, with the read's failure. */
type HoldRead = Readonly<{ held: Set<string>; unread: Set<string>; failure: unknown }>;

/** A person a send is about, with their organization where the send names one. */
type Recipient = Readonly<{ userId: string; organizationId?: string; groupId?: string }>;

/** The sign-up hold could not be read, so the call it gates was not sent. */
export class NurturingHoldUnreadError extends Error {
  /** The call's shape (type, event, trait keys): never a person's id or value. */
  readonly path: string;

  /** No cause is kept: log serialisers print it, and a database error can carry its query. */
  constructor({ path }: { path: string }) {
    super(`the sign-up hold could not be read for ${path}`);
    this.name = "NurturingHoldUnreadError";
    this.path = path;
  }
}

/** The ids a log line names: one as itself, several as a list, an unknown one left out. */
function idsOf(recipients: readonly Recipient[]): Record<string, string | string[]> {
  const listed = (name: string, ids: readonly (string | undefined)[]) => {
    const [first, ...rest] = [...new Set(ids.filter((id) => id !== undefined))];
    if (first === undefined) return {};
    return rest.length === 0 ? { [name]: first } : { [`${name}s`]: [first, ...rest] };
  };
  return {
    ...listed(
      "userId",
      recipients.map(({ userId }) => userId),
    ),
    ...listed(
      "organizationId",
      recipients.map(({ organizationId, groupId }) => organizationId ?? groupId),
    ),
  };
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

type TrackInput = Readonly<{
  userId: string;
  event: CioEventName;
  properties?: Record<string, unknown>;
  messageId?: string;
}>;

/**
 * Every person call passes here: one waiting on sign-up review is dropped (ADR-223), the rest
 * gain the person's email or are dropped (withPersonEmails). A failed hold or address read sends
 * nothing: OrThrow variants reject so the job retries; the rest drop the call, a failed hold read
 * only for the people whose own read fails. Identifies go first.
 */
export class NurturingService {
  private readonly channel: CustomerIoChannel;
  /** The address has one home: read fresh from the user module, one query per send. */
  private readonly users: Pick<UserApi, "getProfiles">;
  private readonly holds: Pick<OrganizationApi, "findHeldSignUps"> | undefined;
  private readonly heldMarks: Pick<NurturingHeldBackService, "markPerson"> | undefined;

  private readonly logger: HoldLogger;

  private constructor({
    channel,
    users,
    holds,
    heldMarks,
    logger = createLogger("langwatch:nurturing:hold"),
  }: Parameters<typeof NurturingService.create>[0]) {
    this.logger = logger;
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
    logger,
  }: {
    channel: CustomerIoChannel;
    users: Pick<UserApi, "getProfiles">;
    /** Absent where nothing is gated, as in a test of the calls themselves. */
    holds?: Pick<OrganizationApi, "findHeldSignUps">;
    /** Remembers who was held, for the Accept that follows. */
    heldMarks?: Pick<NurturingHeldBackService, "markPerson">;
    logger?: HoldLogger;
  }): NurturingService {
    return new NurturingService({ channel, users, holds, heldMarks, logger });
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

  /**
   * Asked before a one-off send takes its claim, so a held one is not recorded as sent. A failed
   * hold read answers held: nothing is sent or claimed. `path` names the send in that log line.
   */
  async isHeld({ userId, organizationId, path }: Recipient & { path: string }): Promise<boolean> {
    const calls = [{ userId, organizationId }];
    return (await this.withoutHeldOrNone({ calls, path })).length === 0;
  }

  /**
   * As isHeld, but a failed hold read rejects and marks nothing, so the delivery retries. Only for
   * a job that gives its claim back on a throw: signed_up, joins and claimed calls.
   */
  async isHeldOrThrow({
    userId,
    organizationId,
    path,
  }: Recipient & { path: string }): Promise<boolean> {
    return (await this.withoutHeld({ calls: [{ userId, organizationId }], path })).length === 0;
  }

  /** Which of these people are not held; never one whose hold cannot be read. */
  async openUserIds({
    userIds,
    path,
  }: {
    userIds: readonly string[];
    path: string;
  }): Promise<string[]> {
    const open = await this.withoutHeldOrNone({
      calls: userIds.map((userId) => ({ userId })),
      path,
    });
    return open.map(({ userId }) => userId);
  }

  /** As openUserIds, but a failed hold read rejects, so the job retries. */
  async openUserIdsOrThrow({
    userIds,
    path,
  }: {
    userIds: readonly string[];
    path: string;
  }): Promise<string[]> {
    const open = await this.withoutHeld({ calls: userIds.map((userId) => ({ userId })), path });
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
    const path = pathOf([{ type: "group", userId, groupId, traits }]);
    const open = await this.withoutHeldOrNone({ calls: [{ userId, groupId }], path });
    if (open.length > 0) await this.channel.groupUser({ userId, groupId, traits });
  }

  /**
   * The channel's trait update, for a person who is not held: true when it was sent. Rejects when
   * Customer.io refuses it; a failed hold read only skips, as the shared sweep must carry on.
   */
  async updatePersonOrThrow(
    input: Parameters<CustomerIoChannel["updatePersonOrThrow"]>[0],
  ): Promise<boolean> {
    const path = pathOf([{ type: "identify", ...input }]);
    const open = await this.withoutHeldOrNone({ calls: [input], path });
    if (open.length === 0) return false;
    await this.channel.updatePersonOrThrow(input);
    return true;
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

  /** As withEmails, but a failed read sends nothing; a failed hold read is already logged. */
  private withEmailsOrNone(calls: readonly CioBatchCall[]): Promise<CioBatchCall[]> {
    return this.withEmails(calls, { isolating: true }).catch((error: unknown) => {
      if (!(error instanceof NurturingHoldUnreadError)) reportFailure(error);
      return [];
    });
  }

  /** As withoutHeld, but a failed hold read sends nothing and does not reject. */
  private withoutHeldOrNone<Call extends Recipient>(
    input: Readonly<{ calls: readonly Call[]; path: string }>,
  ): Promise<Call[]> {
    return this.withoutHeld({ ...input, isolating: true }).catch((error: unknown) => {
      if (error instanceof NurturingHoldUnreadError) return [];
      throw error;
    });
  }

  /**
   * Fails closed: a lost call beats a held person being emailed. A failed hold read is logged
   * once, by `path`, and rejects with NurturingHoldUnreadError; the caller drops or retries.
   * `isolating`, for a call that is dropped rather than retried: a failed read of several people
   * is asked again per person, so only those whose own read fails lose the call.
   */
  private async withoutHeld<Call extends Recipient>({
    calls,
    path,
    isolating = false,
  }: Readonly<{ calls: readonly Call[]; path: string; isolating?: boolean }>): Promise<Call[]> {
    if (!this.holds || calls.length === 0) return [...calls];
    const userIds = [...new Set(calls.map((call) => call.userId))];
    const { held, unread, failure } = await this.heldAmong({ userIds, isolating });
    if (unread.size > 0) {
      this.logger.error(
        {
          path,
          ...idsOf(calls.filter((call) => unread.has(call.userId))),
          errorName: errorNameOf(failure),
        },
        "the sign-up hold could not be read: nothing is sent for this call",
      );
      if (unread.size === userIds.length) throw new NurturingHoldUnreadError({ path });
    }
    return calls.filter((call) => !held.has(call.userId) && !unread.has(call.userId));
  }

  /** The held, marked for the Accept, and whose hold could not be read: never marked. */
  private async heldAmong({
    userIds,
    isolating,
  }: Readonly<{ userIds: readonly string[]; isolating: boolean }>): Promise<HoldRead> {
    try {
      return { held: await this.readHeld(userIds), unread: new Set(), failure: undefined };
    } catch (failure) {
      if (!isolating || userIds.length === 1) {
        return { held: new Set(), unread: new Set(userIds), failure };
      }
      const readEach = (ids: readonly string[]) =>
        Promise.allSettled(ids.map((userId) => this.readHeld([userId])));
      // The first few go alone: if they all fail too, the store is down and the rest go unread.
      const probe = await readEach(userIds.slice(0, HOLD_PROBE_READS));
      const rest = userIds.slice(HOLD_PROBE_READS);
      const reads = probe.some((read) => read.status === "fulfilled")
        ? [...probe, ...(await readEach(rest))]
        : probe;
      const unread = new Set(userIds.filter((_, index) => reads[index]?.status !== "fulfilled"));
      const held = reads.flatMap((read) => (read.status === "fulfilled" ? [...read.value] : []));
      return { held: new Set(held), unread, failure };
    }
  }

  /** Rejects when the hold cannot be read; the held are marked for the Accept. */
  private async readHeld(userIds: readonly string[]): Promise<Set<string>> {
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

  private async withEmails(
    all: readonly CioBatchCall[],
    { isolating = false }: Readonly<{ isolating?: boolean }> = {},
  ): Promise<CioBatchCall[]> {
    // A channel without a key sends nothing, so nothing is read for it.
    if (!this.channel.isEnabled()) return [...all];
    const calls = await this.withoutHeld({ calls: all, path: pathOf(all), isolating });
    const userIds = personUserIdsOf(calls);
    if (userIds.length === 0) return calls;
    const profiles = await this.users.getProfiles({ userIds });
    const emails = new Map(
      profiles.flatMap((profile) => (profile.email ? [[profile.id, profile.email] as const] : [])),
    );
    return withPersonEmails({ calls, emails });
  }
}
