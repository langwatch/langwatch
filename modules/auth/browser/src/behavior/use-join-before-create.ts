import { identityClient } from "@langwatch/identity-client";
import { useCallback, useRef } from "react";

import {
  type JoinableOrganization,
  joinLookupDecisionSchema,
} from "../model/join-before-create.ts";
import { hardRedirect } from "./hard-redirect.ts";
import { useSignUpFirstTouch } from "./use-sign-up-first-touch.ts";

/**
 * D12's join-before-create reads and the two ways on. The lookup resolves the
 * caller's verified addresses server-side; the session email only enables it.
 */
export function useJoinBeforeCreate({ enabled }: { enabled: boolean }) {
  const lookup = identityClient.identity.joinRequests.lookup.useQuery(void 0, {
    enabled,
    select: (answer) => joinLookupDecisionSchema.parse(answer),
  });
  const mine = identityClient.identity.joinRequests.mine.useQuery(void 0, { enabled });
  const askToJoin = identityClient.identity.joinRequests.request.useMutation();
  const dismissOffer = identityClient.identity.joinRequests.dismissOffer.useMutation();
  const utils = identityClient.useUtils();
  // Workspace creation is a full navigation away: the sign-up's first touch rides on it.
  const home = useSignUpFirstTouch().carry("/");

  const continueToWorkspaceCreation = useCallback(() => hardRedirect(home), [home]);

  // Recorded so the welcome screen does not ask again; a failed save still lets them on.
  const declineAndContinue = useCallback(
    () => dismissOffer.mutate({}, { onSettled: () => hardRedirect(home) }),
    [dismissOffer, home],
  );

  const requestJoin = useCallback(
    (organization: JoinableOrganization) => {
      askToJoin.mutate(
        { organizationId: organization.id },
        { onSuccess: () => void utils.identity.joinRequests.mine.invalidate() },
      );
    },
    [askToJoin, utils],
  );

  // Rendering may repeat before navigation; the walk-in must not.
  const admitted = useRef(false);
  const admitAndLand = useCallback(
    (organization: JoinableOrganization) => {
      if (admitted.current) return;
      admitted.current = true;
      askToJoin.mutate(
        { organizationId: organization.id },
        { onSettled: () => hardRedirect(home) },
      );
    },
    [askToJoin, home],
  );

  return {
    lookup,
    mine,
    requestError: askToJoin.error,
    continueToWorkspaceCreation,
    declineAndContinue,
    declining: dismissOffer.isPending,
    requestJoin,
    admitAndLand,
  };
}
