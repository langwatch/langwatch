import {
  type HumanCheckWidgetProps,
  useHumanCheck,
  withCaptchaToken,
} from "@langwatch/auth-client";
import { identityClient } from "@langwatch/identity-client";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../../../behavior/organization-api.ts";
import { useShowErrorToast } from "../../../behavior/organization-feedback.ts";
import { useOrganizationHost } from "../../../model/organization-host.ts";
import { joinOfferView, type JoinOfferView } from "../model/join-offer.ts";

type JoinOrigin = "web" | "cli";

/** The offer, the waiting state and the answers a person can give, as props. */
export function useJoinOffer({
  currentOrganizationId,
  origin = "web",
}: {
  currentOrganizationId: string | null;
  origin?: JoinOrigin;
}): {
  view: JoinOfferView | null;
  asking: boolean;
  dismissing: boolean;
  accepting: boolean;
  /** The invisible check the accept button takes its token from; null without a site key. */
  humanCheck: HumanCheckWidgetProps | null;
  ask: (organizationId: string) => void;
  dismiss: (onDismissed?: () => void) => void;
  accept: (inviteCode: string) => Promise<void>;
  setInvitationAside: () => void;
  checkAgain: () => void;
} {
  // Leading with an invitation and walking through an automatic door are the
  // welcome screen's alone: a dashboard has an organization in view (ADR-171 v6).
  const onboarding = currentOrganizationId === null;
  const offer = identityClient.identity.joinRequests.offer.useQuery();
  const mine = identityClient.identity.joinRequests.mine.useQuery();
  const invitations = api.invite.pendingForMe.useQuery({}, { enabled: onboarding });
  const dismissOffer = identityClient.identity.joinRequests.dismissOffer.useMutation();
  const askToJoin = identityClient.identity.joinRequests.request.useMutation();
  const acceptInvite = api.invite.acceptInvite.useMutation();
  // Accepting is the invitation's one write, so it passes auth's human check first (ADR-211 v5).
  const humanCheck = useHumanCheck({ siteKey: useOrganizationHost().turnstileSiteKey() });
  const [waitingForCheck, setWaitingForCheck] = useState(false);
  const utils = api.useUtils();
  const joinUtils = identityClient.useUtils();
  const showErrorToast = useShowErrorToast();
  // For this visit only: the invitation still stands, so nothing lasting is recorded.
  const [invitationSetAside, setInvitationSetAside] = useState(false);

  // A failed read is not an empty one: it may hide the invitation, so the door stays shut.
  const noInvitation = invitations.isSuccess && invitations.data.length === 0;
  const admitting = useAutomaticAdmission({
    admit: onboarding && noInvitation && offer.data?.outcome === "auto",
    origin,
  });

  const ask = useCallback(
    (organizationId: string) =>
      askToJoin.mutate(
        { organizationId, origin },
        {
          onSuccess: () => {
            void joinUtils.identity.joinRequests.mine.invalidate();
            void joinUtils.identity.joinRequests.offer.invalidate();
          },
          onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't ask to join" }),
        },
      ),
    [askToJoin, origin, showErrorToast, joinUtils],
  );

  const dismiss = useCallback(
    (onDismissed?: () => void) =>
      dismissOffer.mutate(
        {},
        {
          onSuccess: () => {
            void joinUtils.identity.joinRequests.offer.invalidate();
            onDismissed?.();
          },
          onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't save that" }),
        },
      ),
    [dismissOffer, showErrorToast, joinUtils],
  );

  const { takeToken } = humanCheck;
  const accept = useCallback(
    async (inviteCode: string) => {
      setWaitingForCheck(true);
      const token = await takeToken().finally(() => setWaitingForCheck(false));
      acceptInvite.mutate(
        { inviteCode, ...withCaptchaToken(token) },
        {
          onSuccess: () => {
            void utils.organization.getAll.invalidate();
            void utils.invite.pendingForMe.invalidate();
            // Accepting withdrew any open request; the cached one must not bring the wait back.
            void joinUtils.identity.joinRequests.mine.invalidate();
            void joinUtils.identity.joinRequests.offer.invalidate();
          },
          onError: (error) => {
            showErrorToast({ error, fallbackTitle: "Couldn't accept the invitation" });
            // A withdrawn invitation drops off on the re-read instead of failing again.
            void utils.invite.pendingForMe.invalidate();
          },
        },
      );
    },
    [acceptInvite, utils, showErrorToast, joinUtils, takeToken],
  );

  // An approval lands as a membership, so the organizations are read again with the request.
  const checkAgain = useCallback(() => {
    void joinUtils.identity.joinRequests.mine.invalidate();
    void utils.organization.getAll.invalidate();
  }, [joinUtils, utils]);

  const settled = !offer.isPending && !mine.isPending && !(onboarding && invitations.isPending);
  const view = settled
    ? joinOfferView({
        decision: offer.data,
        waitingOn: mine.data ?? [],
        currentOrganizationId,
        invitation: onboarding && !invitationSetAside ? (invitations.data?.[0] ?? null) : null,
        askHeldDown: invitationSetAside || (onboarding && invitations.isError),
        admitting,
      })
    : null;

  return {
    view,
    asking: askToJoin.isPending,
    dismissing: dismissOffer.isPending,
    accepting: acceptInvite.isPending || waitingForCheck,
    humanCheck: humanCheck.widget,
    ask,
    dismiss,
    accept,
    setInvitationAside: () => setInvitationSetAside(true),
    checkAgain,
  };
}

/**
 * Walks through an automatic door once per mount: a second admission would be the same request
 * twice, refused as already pending. Answers whether the "one moment" screen should stay up; a
 * refused admission says why and steps aside so the screen beneath is reachable.
 */
function useAutomaticAdmission({ admit, origin }: { admit: boolean; origin: JoinOrigin }): boolean {
  const admitAutomatically = identityClient.identity.joinRequests.admitAutomatically.useMutation();
  const utils = api.useUtils();
  const joinUtils = identityClient.useUtils();
  const showErrorToast = useShowErrorToast();
  const fired = useRef(false);

  useEffect(() => {
    if (!admit || fired.current) return;
    fired.current = true;
    admitAutomatically.mutate(
      { origin },
      {
        onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't join just now" }),
        onSettled: () => {
          void utils.organization.getAll.invalidate();
          void joinUtils.identity.joinRequests.offer.invalidate();
          void joinUtils.identity.joinRequests.mine.invalidate();
        },
      },
    );
  }, [admit, origin, admitAutomatically, utils, showErrorToast, joinUtils]);

  return admit && !admitAutomatically.isError;
}
