/**
 * What the Manage seats drawer does once the administrator confirms: invite into seats already
 * held, or change the Growth subscription in place and then invite.
 * @see specs/licensing/seat-buying.feature
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { useHumanCheck, withCaptchaToken } from "@langwatch/auth-client";
import { useState } from "react";

import { billingApi } from "../../behavior/billing-api.ts";
import { type BillingHostApi, useBillingHost } from "../../model/billing-host.ts";
import { OrganizationUserRole, TeamUserRole } from "../../model/prisma-types.ts";
import { joinEmails } from "../../model/seat-purchase.ts";

/** A confirmed Growth change: full seats, Developer seats, and who to invite after. */
export type SeatCommit = {
  seats: number | undefined;
  quotedAt: number | undefined;
  developer: { quantity: number; quotedAt: number | undefined } | undefined;
  emails: string[];
  /** The toast once done; none when the drawer says so itself. */
  successTitle: string | undefined;
};

/** How a commit ended: all done, refused before anything changed, or changed but not invited. */
export type SeatCommitOutcome = "committed" | "refused" | "notInvited";

type CreateInvites = (input: {
  organizationId: string;
  invites: {
    email: string;
    role: OrganizationUserRole;
    teams?: { teamId: string; role: TeamUserRole }[];
  }[];
  captchaToken?: string;
}) => Promise<unknown>;

type CheckInvites = (input: {
  organizationId: string;
  invites: { email: string; role: OrganizationUserRole }[];
}) => Promise<unknown>;

type SetDeveloperSeats = (input: {
  organizationId: string;
  quantity: number;
  quotedAt?: number;
}) => Promise<unknown>;

/** Sends the invitations; a refusal or an empty answer is reported and answers false. */
async function sendInvites({
  host,
  createInvites,
  organizationId,
  activeTeamId,
  emails,
  captchaToken,
}: {
  host: BillingHostApi;
  createInvites: CreateInvites;
  organizationId: string;
  activeTeamId: string | undefined;
  emails: string[];
  captchaToken: string | undefined;
}): Promise<boolean> {
  if (emails.length === 0) return true;
  const teams = activeTeamId
    ? { teams: [{ teamId: activeTeamId, role: TeamUserRole.MEMBER }] }
    : {};
  try {
    const created = await createInvites({
      organizationId,
      invites: emails.map((email) => ({
        email: email.toLowerCase(),
        role: OrganizationUserRole.MEMBER,
        ...teams,
      })),
      ...withCaptchaToken(captchaToken),
    });
    if (Array.isArray(created) && created.length > 0) return true;
    host.failed({
      error: void 0,
      fallbackTitle: "No invitations were sent",
      description: "None of these addresses could be invited. Check them and try again.",
    });
    return false;
  } catch (error) {
    host.failed({ error, fallbackTitle: "Couldn't send invites" });
    return false;
  }
}

/**
 * Asks the server whether these addresses can be invited before a seat is bought for them: an
 * address that already belongs to a member is refused here, so nothing is charged for it.
 */
async function invitesAccepted({
  host,
  checkInvites,
  organizationId,
  emails,
}: {
  host: BillingHostApi;
  checkInvites: CheckInvites;
  organizationId: string;
  emails: string[];
}): Promise<boolean> {
  if (emails.length === 0) return true;
  try {
    await checkInvites({
      organizationId,
      invites: emails.map((email) => ({
        email: email.toLowerCase(),
        role: OrganizationUserRole.MEMBER,
      })),
    });
    return true;
  } catch (error) {
    host.failed({ error, fallbackTitle: "Couldn't add these people" });
    return false;
  }
}

/** Changes the Developer seats; a refusal is reported and answers false. */
async function changeDeveloperSeats({
  host,
  setDeveloperSeats,
  organizationId,
  developer,
}: {
  host: BillingHostApi;
  setDeveloperSeats: SetDeveloperSeats;
  organizationId: string;
  developer: NonNullable<SeatCommit["developer"]>;
}): Promise<boolean> {
  try {
    await setDeveloperSeats({
      organizationId,
      quantity: developer.quantity,
      ...(developer.quotedAt === undefined ? {} : { quotedAt: developer.quotedAt }),
    });
    return true;
  } catch (error) {
    host.failed({ error, fallbackTitle: "Couldn't update your developer seats" });
    return false;
  }
}

/**
 * The invitations are asked first, then the full seats, then Developer seats, then the invites
 * are sent; stops at the first refusal, so a refused invitation buys no seat.
 */
async function commitChange({
  host,
  change,
  check,
  commitSeats,
  setDeveloperSeats,
  send,
  organizationId,
  onChanged,
}: {
  host: BillingHostApi;
  change: SeatCommit;
  check: (emails: string[]) => Promise<boolean>;
  commitSeats: (input: { newSeats: number; quotedAt: number | undefined }) => Promise<boolean>;
  setDeveloperSeats: SetDeveloperSeats;
  send: (emails: string[]) => Promise<boolean>;
  organizationId: string;
  onChanged: () => void;
}): Promise<SeatCommitOutcome> {
  if (!(await check(change.emails))) return "refused";
  const seatsChanged =
    change.seats === undefined ||
    (await commitSeats({ newSeats: change.seats, quotedAt: change.quotedAt }));
  if (!seatsChanged) return "refused";
  const developerChanged =
    change.developer === undefined ||
    (await changeDeveloperSeats({
      host,
      setDeveloperSeats,
      organizationId,
      developer: change.developer,
    }));
  if (!developerChanged) {
    onChanged();
    return "refused";
  }
  const invited = await send(change.emails);
  onChanged();
  if (!invited) return "notInvited";
  if (change.successTitle) host.succeeded({ title: change.successTitle });
  return "committed";
}

/**
 * A batch's token, or null once a refused check was reported; `required` refuses a check that
 * gave none. A batch inviting nobody asks nothing.
 */
async function batchToken({
  host,
  humanCheck,
  emails,
  required,
  setWaiting,
}: {
  host: BillingHostApi;
  humanCheck: ReturnType<typeof useHumanCheck>;
  emails: string[];
  required: boolean;
  setWaiting: (waiting: boolean) => void;
}): Promise<{ token: string | undefined } | null> {
  if (emails.length === 0) return { token: undefined };
  setWaiting(true);
  try {
    return { token: await (required ? humanCheck.requireToken() : humanCheck.takeToken()) };
  } catch (error) {
    host.failed({ error, fallbackTitle: "Couldn't send invites" });
    return null;
  } finally {
    setWaiting(false);
  }
}

export function useSeatPurchase({
  organizationId,
  activeTeamId,
  commitSeats,
  onChanged,
}: {
  organizationId: string | undefined;
  activeTeamId: string | undefined;
  /** Changes the full seats; a failure was already reported and answers false. */
  commitSeats: (input: { newSeats: number; quotedAt: number | undefined }) => Promise<boolean>;
  onChanged: () => void;
}) {
  const host = useBillingHost();
  const createInvites = billingApi.invite.createInvites.useMutation();
  const checkInvites = billingApi.invite.checkInvites.useMutation();
  const setDeveloperSeats = billingApi.subscription.setDeveloperSeats.useMutation();
  // Sending invitations passes auth's human check (ADR-211 v5), asked before a seat is bought.
  const humanCheck = useHumanCheck({ siteKey: host.turnstileSiteKey() });
  const [waitingForCheck, setWaitingForCheck] = useState(false);

  const takeToken = ({ emails, required }: { emails: string[]; required: boolean }) =>
    batchToken({ host, humanCheck, emails, required, setWaiting: setWaitingForCheck });

  const send = (orgId: string, emails: string[], captchaToken: string | undefined) =>
    sendInvites({
      host,
      createInvites: createInvites.mutateAsync,
      organizationId: orgId,
      activeTeamId,
      emails,
      captchaToken,
    });

  /** Invites into seats the plan already covers. */
  const invite = async (emails: string[]): Promise<boolean> => {
    if (!organizationId) return false;
    const taken = await takeToken({ emails, required: false });
    if (!taken || !(await send(organizationId, emails, taken.token))) return false;
    host.succeeded({
      title: `${emails.length === 1 ? "Invite" : "Invites"} sent to ${joinEmails(emails)}.`,
    });
    onChanged();
    return true;
  };

  const commit = async (change: SeatCommit): Promise<SeatCommitOutcome> => {
    if (!organizationId) return "refused";
    const taken = await takeToken({ emails: change.emails, required: true });
    if (!taken) return "refused";
    return commitChange({
      host,
      change,
      check: (emails) =>
        invitesAccepted({
          host,
          checkInvites: checkInvites.mutateAsync,
          organizationId,
          emails,
        }),
      commitSeats,
      setDeveloperSeats: setDeveloperSeats.mutateAsync,
      send: (emails) => send(organizationId, emails, taken.token),
      organizationId,
      onChanged,
    });
  };

  return {
    invite,
    commit,
    isWorking:
      waitingForCheck ||
      createInvites.isPending ||
      checkInvites.isPending ||
      setDeveloperSeats.isPending,
    /** The invisible check the invitations take their token from; null without a site key. */
    humanCheck: humanCheck.widget,
  };
}
