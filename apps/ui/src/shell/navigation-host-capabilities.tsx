/**
 * The module capabilities the chrome draws, by `./declaration` (ARCHITECTURE.md
 * 10.1): organization's join prompts, user's account-security offer where
 * there is no join offer, and user's second-factor enrolment gate.
 */

import { lazyChunk, loadChunk } from "@langwatch/browser-host/navigation";
import { organizationWeb } from "@langwatch/organization-browser/declaration";
import { JoinOfferToken, type JoinOfferProps } from "@langwatch/organization-client";
import { userWeb } from "@langwatch/user-browser/declaration";
import { lazy, Suspense, type ComponentType, type ReactNode } from "react";

// Fetched with the shell, not on first render: main drew the offer statically, and a
// chunk requested only after the join queries resolve arrives seconds after sign-in.
const joinOfferChunk = loadChunk(loadLentJoinOffer);
const secureAccountNudgeChunk = loadChunk(
  userWeb.installation.capabilities.secureAccountNudge.load,
);
const JoinYourTeamTakeover = lazy(() => joinOfferChunk);
const SecureAccountNudge = lazy(() => secureAccountNudgeChunk);
const TeamAccessWaiting = lazyChunk<TeamAccessWaitingProps>(
  organizationWeb.installation.capabilities.teamAccessWaiting.load,
);
const organizationMfaGateChunk = loadChunk(
  userWeb.installation.capabilities.organizationMfaGate.load,
);
const OrganizationMfaGate = lazy(() => organizationMfaGateChunk);

function isJoinOffer(loaded: unknown): loaded is { default: ComponentType<JoinOfferProps> } {
  return (
    typeof loaded === "object" &&
    loaded !== null &&
    "default" in loaded &&
    typeof loaded.default === "function"
  );
}

async function loadLentJoinOffer() {
  const lend = organizationWeb.installation.lends.find(
    ({ token }) => token.key === JoinOfferToken.key,
  );
  const loaded = lend !== undefined && "load" in lend ? await lend.load() : undefined;
  if (!isJoinOffer(loaded)) throw new Error("organization lends no join offer");
  return loaded;
}

export function joinOffer({
  currentOrganizationId,
}: {
  currentOrganizationId: string | null | undefined;
}): ReactNode {
  return (
    <Suspense fallback={null}>
      <JoinYourTeamTakeover
        currentOrganizationId={currentOrganizationId}
        fallback={<SecureAccountNudge />}
      />
    </Suspense>
  );
}

interface TeamAccessWaitingProps {
  organizationName: string;
  onCheckAccess: () => void;
  /** Set when the address named a project the reader cannot open. */
  projectSlug?: string;
}

export function teamAccessWaiting(props: TeamAccessWaitingProps): ReactNode {
  return (
    <Suspense fallback={null}>
      <TeamAccessWaiting {...props} />
    </Suspense>
  );
}

/** Fetched with the shell, so the body waits on no chunk of its own after the first paint. */
export function organizationMfaGate({
  organizationId,
  isPersonalScope,
  body,
}: {
  organizationId: string | undefined;
  isPersonalScope: boolean;
  body: ReactNode;
}): ReactNode {
  return (
    <Suspense fallback={null}>
      <OrganizationMfaGate organizationId={organizationId} isPersonalScope={isPersonalScope}>
        {body}
      </OrganizationMfaGate>
    </Suspense>
  );
}
