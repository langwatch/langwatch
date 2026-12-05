// The seat-quote modal is `@langwatch/workflow-browser`'s singleton store; see
// `use-license-enforcement.ts` for why the address travels and the modal does not.
import { useHumanCheck, withCaptchaToken } from "@langwatch/auth-client";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { useLentHooks } from "@langwatch/browser-host/lent";
import { UpgradeModalToken } from "@langwatch/enterprise-licensing-client";
import { useRef, useState } from "react";
import type { SubmitHandler } from "react-hook-form";

import type { MembersForm } from "../model/member-invite-form.ts";
import { useOrganizationHost } from "../model/organization-host.ts";
import { OrganizationUserRole } from "../model/prisma-types.ts";
import { api } from "./organization-api.ts";
import {
  type OrganizationToaster,
  useOrganizationToaster,
  useShowErrorToast,
} from "./organization-feedback.ts";
import { useLicenseEnforcement } from "./use-license-enforcement.ts";

type SeatDecision =
  | { kind: "proceed" }
  | { kind: "expand"; currentSeats: number; newSeats: number }
  | { kind: "upgrade" };

/**
 * Whether new full members fit the seat limit, and if not, whether the plan expands in place.
 * Limits not loaded yet proceed optimistically; the server is the final guard.
 */
function seatDecision({
  invites,
  limitInfo,
  activePlanSource,
  pricingModel,
}: {
  invites: MembersForm["invites"];
  limitInfo: { current: number; max: number } | undefined | null;
  activePlanSource?: "license" | "subscription" | "free";
  pricingModel?: string;
}): SeatDecision {
  // A Developer seat (ADR-171) sits in neither metered pool, so it adds no full seat.
  const newFullMembers = invites.filter(
    (invite) =>
      invite.orgRole === OrganizationUserRole.ADMIN ||
      invite.orgRole === OrganizationUserRole.MEMBER,
  ).length;
  if (newFullMembers === 0 || !limitInfo) return { kind: "proceed" };
  const newSeats = limitInfo.current + newFullMembers;
  if (newSeats <= limitInfo.max) return { kind: "proceed" };
  if (activePlanSource === "subscription" && pricingModel === "SEAT_EVENT") {
    return { kind: "expand", currentSeats: limitInfo.max, newSeats };
  }
  return { kind: "upgrade" };
}

/** The invites whose email did not go out, so their links are shown instead. */
function unsentInvites(
  created: readonly (
    | { invite?: { inviteCode: string; email: string }; emailNotSent?: boolean }
    | null
    | undefined
  )[],
): { inviteCode: string; email: string }[] {
  return created.flatMap((entry) =>
    entry?.invite && entry.emailNotSent
      ? [{ inviteCode: entry.invite.inviteCode, email: entry.invite.email }]
      : [],
  );
}

function invitesCreatedToast({
  count,
  hasEmailProvider,
  billingOnlyEmail,
}: {
  count: number;
  hasEmailProvider: boolean;
  /** The one person invited as Billing only, named in the toast. */
  billingOnlyEmail?: string;
}) {
  if (billingOnlyEmail) {
    return {
      title: `${billingOnlyEmail} was invited as Billing only`,
      description: hasEmailProvider
        ? "They see the plan and invoices and can upgrade, without taking a seat."
        : "View invite link under actions menu.",
      type: "success",
      duration: 5000,
    };
  }
  return {
    title: `${count > 1 ? "Invites" : "Invite"} created successfully`,
    description: hasEmailProvider
      ? "All invites have been sent."
      : "All invites have been created. View invite link under actions menu.",
    type: "success",
    duration: 2000,
  };
}

/** A batch the server answered with no invitation written: nothing was sent, so say so. */
function noInvitesCreatedToast() {
  return {
    title: "No invitations were sent",
    description:
      "None of these addresses could be invited. Check the addresses and teams, then try again.",
    type: "error",
    duration: 5000,
  };
}

/** Seats were already bought for this batch, so a failed send must not read as nothing done. */
function seatsBoughtToast(nextStep: string) {
  return {
    title: "Seats updated, invitations not sent",
    description: `Your seats were bought. ${nextStep}`,
    type: "error",
    duration: 8000,
  };
}

/** A refused batch in the server's own copy; after a seat purchase, says the seats were bought. */
function reportInviteFailure({
  error,
  afterSeatChange,
  toaster,
  fail,
}: {
  error: unknown;
  afterSeatChange: boolean;
  toaster: OrganizationToaster;
  fail: (error: unknown, fallbackTitle: string) => void;
}) {
  if (afterSeatChange) toaster.create(seatsBoughtToast("Invite these people again in a moment."));
  fail(error, "Couldn't send the invites");
}

/** The email of a batch that is one Billing only invite, which the toast names. */
function soleBillingOnlyEmail(invites: MembersForm["invites"]): string | undefined {
  const [only] = invites;
  if (invites.length !== 1 || !only?.billingOnly) return undefined;
  return only.email.toLowerCase();
}

type CreatedInvites = Parameters<typeof unsentInvites>[0];

/** Reports the batch: an empty answer stays open as a failure, never as sent. */
function afterInvitesCreated({
  created,
  toaster,
  hasEmailProvider,
  billingOnlyEmail,
  afterSeatChange,
  onCreated,
}: {
  created: CreatedInvites;
  toaster: OrganizationToaster;
  hasEmailProvider: boolean;
  billingOnlyEmail: string | undefined;
  afterSeatChange: boolean;
  onCreated: (unsent: { inviteCode: string; email: string }[]) => void;
}) {
  const count = created.filter(Boolean).length;
  if (count === 0) {
    toaster.create(
      afterSeatChange
        ? seatsBoughtToast("None of these addresses could be invited. Check them and invite again.")
        : noInvitesCreatedToast(),
    );
    return;
  }
  onCreated(unsentInvites(created));
  toaster.create(
    invitesCreatedToast({
      count,
      hasEmailProvider,
      ...(count === 1 && billingOnlyEmail ? { billingOnlyEmail } : {}),
    }),
  );
}

function inviteResentToast({ emailSent }: { emailSent: boolean }) {
  return {
    title: "Invitation resent",
    description: emailSent
      ? "A fresh invitation is on its way."
      : "A fresh invite link is ready to share.",
    type: "success",
    duration: 5000,
  };
}

/** One invite row as the procedure takes it; a team with no custom role sends none. */
function toInviteInput(invite: MembersForm["invites"][number]) {
  return {
    email: invite.email.toLowerCase(),
    role: invite.orgRole,
    teams: invite.teams.map((team) => ({
      teamId: team.teamId,
      role: team.role,
      ...(team.customRoleId ? { customRoleId: team.customRoleId } : {}),
    })),
    ...(invite.billingOnly ? { billingOnly: true } : {}),
  };
}

/** How a press asks the check: go on without a token, refuse without one, or hold one. */
type PressMode = "take" | "require" | "reserve";

/** One press's token, the form busy meanwhile; `require` and `reserve` refuse a missing one. */
async function pressToken({
  humanCheck,
  mode,
  setWaiting,
}: {
  humanCheck: ReturnType<typeof useHumanCheck>;
  mode: PressMode;
  setWaiting: (waiting: boolean) => void;
}): Promise<string | undefined> {
  setWaiting(true);
  try {
    if (mode === "reserve") {
      await humanCheck.reserveToken();
      return undefined;
    }
    return await (mode === "require" ? humanCheck.requireToken() : humanCheck.takeToken());
  } finally {
    setWaiting(false);
  }
}

/** The seat dialog covers the widget, so its token is held first, while the widget is in reach. */
async function reserveBeforeSeatDialog({
  take,
  fail,
  open,
}: {
  take: (input: { mode: PressMode }) => Promise<string | undefined>;
  fail: (error: unknown, fallbackTitle: string) => void;
  open: () => void;
}): Promise<void> {
  try {
    await take({ mode: "reserve" });
  } catch (error) {
    fail(error, "Couldn't send the invites");
    return;
  }
  open();
}

/** Buys the seats only once the press holds its token, so a refused check buys nothing. */
async function confirmSeatsThenInvite({
  pressing,
  take,
  fail,
  expandSeats,
  invite,
}: {
  pressing: { current: boolean };
  take: (input: { mode: PressMode }) => Promise<string | undefined>;
  fail: (error: unknown, fallbackTitle: string) => void;
  expandSeats: () => Promise<unknown>;
  invite: (captchaToken: string | undefined) => void;
}): Promise<void> {
  if (pressing.current) return;
  pressing.current = true;
  let captchaToken: string | undefined;
  try {
    captchaToken = await take({ mode: "require" });
  } catch (error) {
    pressing.current = false;
    fail(error, "Couldn't send the invites");
    return;
  }
  try {
    await expandSeats();
    invite(captchaToken);
  } catch (error) {
    pressing.current = false;
    fail(error, "Couldn't expand seats");
  }
}

/**
 * Invite mutation handlers: create, resend, revoke. All pricing models go
 * through enforcement first — SEAT_EVENT with an active subscription opens
 * the proration preview, otherwise the standard upgrade modal.
 */
export function useInviteActions({
  organizationId,
  hasEmailProvider,
  onInviteCreated,
  onClose,
  refetchInvites,
  pricingModel,
  activePlanFree: _activePlanFree,
  activePlanType,
  activePlanSource,
}: {
  organizationId: string;
  hasEmailProvider: boolean;
  onInviteCreated: (invites: { inviteCode: string; email: string }[]) => void;
  onClose: () => void;
  refetchInvites: () => void;
  /** Pricing model of the organization (e.g. "SEAT_EVENT", "TIERED"). */
  pricingModel?: string;
  /** Whether the active plan is a free plan (no paid subscription). */
  activePlanFree: boolean;
  /** The active plan type string (e.g. "GROWTH_SEAT_EUR_MONTHLY"). */
  activePlanType: string;
  /** Where the active plan came from ("license", "subscription", or "free"). */
  activePlanSource?: "license" | "subscription" | "free";
}) {
  const toaster = useOrganizationToaster();
  const showErrorToast = useShowErrorToast();
  const membersEnforcement = useLicenseEnforcement("members");
  const membersLiteEnforcement = useLicenseEnforcement("membersLite");
  const upgradeModal = useLentHooks(UpgradeModalToken);
  const analytics = useUiAnalytics();
  const queryClient = api.useUtils();

  /** Invalidate license-limit cache so the next check uses fresh seat counts. */
  const invalidateLimits = () => {
    void queryClient.licenseEnforcement.checkLimit.invalidate();
  };

  const expandSeatsMutation = api.subscription.addTeamMemberOrEvents.useMutation();

  const createInvitesMutation = api.invite.createInvites.useMutation();
  // Sending is what a script would repeat, so it passes auth's human check (ADR-211 v5).
  const humanCheck = useHumanCheck({ siteKey: useOrganizationHost().turnstileSiteKey() });
  // A press waits for its token; a second press meanwhile would send the batch twice.
  const pressing = useRef(false);
  const [waitingForCheck, setWaitingForCheck] = useState(false);
  const deleteInviteMutation = api.invite.deleteInvite.useMutation();
  const resendInviteMutation = api.invite.resendInvite.useMutation();

  const take = ({ mode }: { mode: PressMode }) =>
    pressToken({ humanCheck, mode, setWaiting: setWaitingForCheck });
  const fail = (error: unknown, fallbackTitle: string) => showErrorToast({ error, fallbackTitle });

  const performAdminInvite = ({
    data,
    captchaToken,
    afterSeatChange = false,
  }: {
    data: MembersForm;
    captchaToken: string | undefined;
    afterSeatChange?: boolean;
  }) => {
    const billingOnlyEmail = soleBillingOnlyEmail(data.invites);
    createInvitesMutation.mutate(
      {
        organizationId,
        invites: data.invites.map(toInviteInput),
        ...withCaptchaToken(captchaToken),
      },
      {
        onSuccess: (created) =>
          afterInvitesCreated({
            created,
            toaster,
            hasEmailProvider,
            billingOnlyEmail,
            afterSeatChange,
            onCreated: (unsent) => {
              onInviteCreated(unsent);
              onClose();
              refetchInvites();
              invalidateLimits();
            },
          }),
        onError: (error) => reportInviteFailure({ error, afterSeatChange, toaster, fail }),
        onSettled: () => {
          pressing.current = false;
        },
      },
    );
  };

  const onSubmit: SubmitHandler<MembersForm> = (data) => {
    if (pressing.current) return;
    const performMutation = (form: MembersForm) => {
      pressing.current = true;
      void take({ mode: "take" }).then((token) =>
        performAdminInvite({ data: form, captchaToken: token }),
      );
    };
    const proceedAfterLiteCheck = () => {
      // Billing only takes no seat (ADR-205), so only a real Lite invite asks the Lite pool.
      const asksLiteSeat = data.invites.some(
        (invite) => invite.orgRole === OrganizationUserRole.EXTERNAL && !invite.billingOnly,
      );
      if (!asksLiteSeat) {
        performMutation(data);
        return;
      }
      membersLiteEnforcement.checkAndProceed(() => performMutation(data));
    };

    const decision = seatDecision({
      invites: data.invites,
      limitInfo: membersEnforcement.limitInfo,
      activePlanSource,
      pricingModel,
    });
    if (decision.kind === "proceed") {
      proceedAfterLiteCheck();
      return;
    }
    if (decision.kind === "upgrade") {
      // Over the limit on a plan that cannot expand in place: this opens the upgrade modal.
      membersEnforcement.checkAndProceed(() => {});
      return;
    }

    const { currentSeats, newSeats } = decision;
    const openSeatDialog = () => {
      analytics.track({
        boundary: "organization",
        action: "shown",
        name: "upgrade_modal",
        attributes: { mode: "seats", current: currentSeats, max: newSeats },
      });
      upgradeModal?.openSeats({
        organizationId,
        currentSeats,
        newSeats,
        onConfirm: () =>
          confirmSeatsThenInvite({
            pressing,
            take,
            fail,
            expandSeats: () =>
              expandSeatsMutation.mutateAsync({
                organizationId,
                plan: activePlanType,
                upgradeMembers: true,
                upgradeTraces: false,
                totalMembers: newSeats,
                totalTraces: 0,
              }),
            invite: (captchaToken) =>
              performAdminInvite({ data, captchaToken, afterSeatChange: true }),
          }),
      });
    };
    void reserveBeforeSeatDialog({ take, fail, open: openSeatDialog });
  };

  const revokeInvite = (inviteId: string) => {
    deleteInviteMutation.mutate(
      { inviteId, organizationId },
      {
        onSuccess: () => {
          toaster.create({
            title: "Invitation revoked",
            description: "The invitation link no longer works.",
            type: "success",
            duration: 5000,
          });
          refetchInvites();
          invalidateLimits();
        },
        onError: (error) =>
          showErrorToast({
            error,
            fallbackTitle: "Couldn't revoke the invitation",
          }),
      },
    );
  };

  /**
   * One-click resend (D11): a fresh code, a fresh expiry, a fresh email.
   * Without an email provider the fresh link is surfaced instead, the same
   * way invite creation surfaces it.
   */
  const resendInvite = (inviteId: string) => {
    resendInviteMutation.mutate(
      { inviteId, organizationId },
      {
        onSuccess: (data) => {
          if (data.emailNotSent) {
            onInviteCreated([{ inviteCode: data.invite.inviteCode, email: data.invite.email }]);
          }
          toaster.create(inviteResentToast({ emailSent: hasEmailProvider && !data.emailNotSent }));
          refetchInvites();
        },
        onError: (error) =>
          showErrorToast({
            error,
            fallbackTitle: "Couldn't resend the invitation",
          }),
      },
    );
  };

  const isSubmitting = createInvitesMutation.isPending || waitingForCheck;

  return {
    onSubmit,
    revokeInvite,
    resendInvite,
    isSubmitting,
    /** The invisible check the invite form takes its token from; null without a site key. */
    humanCheck: humanCheck.widget,
  };
}
