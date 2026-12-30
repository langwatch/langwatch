/**
 * Who can join and how accounts stay secure, beside the sign-in cards and
 * independent of the SSO connection lifecycle. Each rule is its own section.
 * Spec: specs/identity/org-access-cluster.feature
 */
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { VStack } from "@langwatch/design-system/primitives";

import { useJoinRequests } from "../../../../behavior/use-join-requests.ts";
import { useTwoStepRequirement } from "../../../../behavior/use-two-step-requirement.ts";
import type { OrganizationHostApi } from "../../../../model/organization-host.ts";
import { useDirectorySeat } from "../../behavior/use-directory-seat.ts";
import { useDocsPlaygroundPolicy } from "../../behavior/use-docs-playground-policy.ts";
import { useSignInSecurity } from "../../behavior/use-sign-in-security.ts";
import { DirectorySeatCard } from "../blocks/directory-seat-card.tsx";
import { DocsPlaygroundCard } from "../blocks/docs-playground-card.tsx";
import { JoinPolicyCard } from "../blocks/join-policy-card.tsx";
import { SessionLimitCard, SignInLockoutCard } from "../blocks/sign-in-security-cards.tsx";
import { TwoStepRequirementCard } from "../blocks/two-step-requirement-card.tsx";

export function OrganizationPolicyCard({
  host,
  organizationId,
  canManage,
}: {
  host: OrganizationHostApi;
  organizationId: string;
  /** `organization:manage`: every rule here is a membership or security setting. */
  canManage: boolean;
}) {
  const joinRequests = useJoinRequests({ organizationId, canManage });
  const twoStep = useTwoStepRequirement({ organizationId, canManage });
  const signInSecurity = useSignInSecurity({ host, organizationId });
  const docsPlayground = useDocsPlaygroundPolicy({ host, organizationId });
  const directorySeat = useDirectorySeat({ host, organizationId });

  if (!canManage) return null;

  return (
    <VStack align="stretch" gap={2} width="full" data-testid="organization-policy">
      <JoinPolicyCard
        key={`${joinRequests.joining.domainJoin}:${joinRequests.joining.joinDomains.join(",")}:${joinRequests.joining.joinerRole}`}
        domainJoin={joinRequests.joining.domainJoin}
        joinDomains={joinRequests.joining.joinDomains}
        joinerRole={joinRequests.joining.joinerRole}
        saving={joinRequests.savingJoining}
        planLocked={twoStep.planLocked}
        planLink={twoStep.planLink}
        ssoLive={twoStep.connection.connected}
        onSave={joinRequests.setJoining}
      />
      {directorySeat.loadFailed && (
        <Banner
          status="error"
          placement="inline"
          title="Couldn't load the seat for new directory members"
          action={<BannerAction onClick={directorySeat.retry}>Retry</BannerAction>}
          data-testid="directory-seat-unloaded"
        >
          The setting could not be read. Retry to read it again.
        </Banner>
      )}
      {directorySeat.show && (
        <DirectorySeatCard
          key={`directory-seat:${directorySeat.directorySeat}`}
          directorySeat={directorySeat.directorySeat}
          saving={directorySeat.saving}
          onSave={directorySeat.save}
        />
      )}
      {twoStep.show && (
        <TwoStepRequirementCard
          mfaRequired={twoStep.mfaRequired}
          heldCount={twoStep.heldCount}
          memberCount={twoStep.members.length}
          connection={twoStep.connection}
          canTurnOn={twoStep.canTurnOn}
          planLocked={twoStep.planLocked}
          planLink={twoStep.planLink}
          saving={twoStep.saving}
          onChange={twoStep.setRequirement}
        />
      )}
      {signInSecurity.show && (
        <>
          <SignInLockoutCard
            key={`lockout:${signInSecurity.settings.lockoutAfterFailedAttempts}:${signInSecurity.settings.lockoutMinutes}`}
            settings={signInSecurity.settings}
            saving={signInSecurity.saving}
            onSave={signInSecurity.save}
          />
          <SessionLimitCard
            key={`session:${signInSecurity.settings.sessionIdleTimeoutMinutes}:${signInSecurity.settings.sessionMaxLifetimeMinutes}`}
            settings={signInSecurity.settings}
            saving={signInSecurity.saving}
            onSave={signInSecurity.save}
          />
        </>
      )}
      {docsPlayground.show && (
        <DocsPlaygroundCard
          sessionsEnabled={docsPlayground.sessionsEnabled}
          saving={docsPlayground.saving}
          onChange={docsPlayground.save}
        />
      )}
    </VStack>
  );
}
