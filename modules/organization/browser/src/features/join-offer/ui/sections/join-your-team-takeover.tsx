import { BrandedCard, BrandedCardPage } from "@langwatch/design-system/branded-card";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, Text } from "@langwatch/design-system/primitives";
import { TurnstileChallenge } from "@langwatch/design-system/turnstile-challenge";
import type { JoinOfferProps } from "@langwatch/organization-client";
import type { ReactNode } from "react";

import { useOrganizationHost } from "../../../../model/organization-host.ts";
import { orgRoleOptions } from "../../../../ui/elements/organization-user-role-field.tsx";
import { useJoinOffer } from "../../behavior/use-join-offer.ts";

/**
 * The post-login offer: "your colleagues are already here", or the wait after
 * asking. A dashboard names its organization to scope the pending request;
 * onboarding omits it so any request still blocks creating a second one.
 */
export function JoinYourTeamTakeover({
  dismissLabel = "Not now, keep working on my own",
  onDismissed,
  fallback = null,
  currentOrganizationId,
  origin = "web",
}: JoinOfferProps) {
  const host = useOrganizationHost();
  const offer = useJoinOffer({ currentOrganizationId: currentOrganizationId ?? null, origin });
  const { view, asking, dismissing, ask, dismiss, checkAgain } = offer;

  if (currentOrganizationId === undefined) return fallback;
  if (view === null) return null;

  if (view.kind === "invitation") {
    const { invitation } = view;
    const seat =
      orgRoleOptions.find((option) => option.value === invitation.role)?.label ?? invitation.role;
    return (
      <Takeover
        title={`You’re invited to join ${invitation.organizationName}`}
        intro={`${invitation.inviterName ?? "An administrator"} has already invited you, with the ${seat} seat.`}
        testId="join-team-invitation"
      >
        {offer.humanCheck ? (
          <TurnstileChallenge key={offer.humanCheck.round} {...offer.humanCheck} />
        ) : null}
        <Button
          colorPalette="orange"
          width="full"
          minHeight="44px"
          loading={offer.accepting}
          onClick={() => void offer.accept(invitation.inviteCode)}
        >
          Accept the invitation to {invitation.organizationName}
        </Button>
        <Button variant="outline" width="full" minHeight="44px" onClick={offer.setInvitationAside}>
          {dismissLabel}
        </Button>
      </Takeover>
    );
  }

  if (view.kind === "admitting") {
    return (
      <Takeover
        title={`Joining ${view.organizationName}`}
        intro="Your colleagues are already here, and this organization lets people on your domain straight in."
        testId="join-team-admitting"
      >
        <Text textStyle="bodySm" color="fg.muted" textAlign="center">
          One moment.
        </Text>
      </Takeover>
    );
  }

  if (view.kind === "waiting") {
    return (
      <Takeover title="Waiting for an administrator" testId="join-team-waiting">
        <Text textStyle="body" color="fg.muted" textAlign="center">
          {waitingSentence(view.organizationNames)} We will email you as soon as somebody answers,
          either way.
        </Text>
        <Button colorPalette="orange" width="full" minHeight="44px" onClick={checkAgain}>
          Check again
        </Button>
        <Button variant="outline" width="full" minHeight="44px" onClick={() => host.signOut()}>
          Sign out
        </Button>
      </Takeover>
    );
  }

  if (view.kind === "company") {
    return (
      <Takeover
        title="Your company signs in with single sign-on"
        intro={`${view.organizationName}'s administrators decide who joins it. Ask one of them to add you.`}
        testId="join-team-company"
      >
        <Button
          variant="outline"
          width="full"
          minHeight="44px"
          loading={dismissing}
          onClick={() => dismiss(onDismissed)}
        >
          {dismissLabel}
        </Button>
      </Takeover>
    );
  }

  if (view.kind === "nothing") return <>{fallback}</>;

  return (
    <Takeover
      title="Your colleagues are already here"
      intro="Join them instead of building in a workspace of your own."
      testId="join-team-takeover"
    >
      {view.organizations.map((organization) => (
        <Button
          key={organization.organizationId}
          colorPalette="orange"
          width="full"
          minHeight="44px"
          loading={asking}
          onClick={() => ask(organization.organizationId)}
        >
          Ask to join {organization.name}
        </Button>
      ))}
      <Button
        variant="outline"
        width="full"
        minHeight="44px"
        loading={dismissing}
        onClick={() => dismiss(onDismissed)}
      >
        {dismissLabel}
      </Button>
      <Text textStyle="bodySm" color="fg.subtle" textAlign="center">
        We will not ask about this domain again.
      </Text>
    </Takeover>
  );
}

/** Who the wait is on: every organization named, or "the administrators" when none can be. */
function waitingSentence(names: readonly string[]): string {
  if (names.length === 0) return "Your request to join is with the administrators.";
  if (names.length === 1) return `Your request to join ${names[0]} is with their administrators.`;
  const listed = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Your requests to join ${listed} are with their administrators.`;
}

/**
 * A cover that a backdrop click cannot dismiss: "not now" is right there, and a
 * stray click is not an answer. Inside it, the branded page and card every
 * standalone page uses.
 */
function Takeover({
  title,
  intro,
  testId,
  children,
}: {
  title: string;
  intro?: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open
      size="cover"
      placement="center"
      closeOnInteractOutside={false}
      closeOnEscape={false}
      onOpenChange={() => void 0}
    >
      <Dialog.Content
        data-testid={testId}
        aria-label={title}
        borderRadius={0}
        padding={0}
        overflowY="auto"
      >
        <BrandedCardPage>
          <BrandedCard title={title} intro={intro}>
            {children}
          </BrandedCard>
        </BrandedCardPage>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export default JoinYourTeamTakeover;
