/**
 * A member who reaches no team, or a project link they cannot open: what they wait for, whom to
 * ask, and Request access. A personal project's address is refused in few words instead, while
 * overseer access is off. Spec: modules/organization/specs/team-access-waiting.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { AccessStateIcon } from "@langwatch/design-system/access-state";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import {
  hasPersonalProjectSlugForm,
  type TeamAccessContacts,
} from "@langwatch/organization-contract";

import { useTeamAccessRequest } from "../../behavior/use-team-access-request.ts";
import { useOrganizationHost } from "../../model/organization-host.ts";
import { PersonalAddressRefusal } from "./personal-address-refusal.tsx";

export type TeamAccessWaitingProps = {
  organizationName: string;
  onCheckAccess: () => void;
  /** The project an address named that this member cannot open; absent on the waiting page. */
  projectSlug?: string;
  /** Off where home is this very page, so the link would only come back here. */
  showsHomeLink?: boolean;
};

function wording({
  organizationName,
  projectSlug,
}: Pick<TeamAccessWaitingProps, "organizationName" | "projectSlug">) {
  if (projectSlug) {
    return {
      title: "You don't have access to this project",
      description: `The project “${projectSlug}” is not open to you, or it does not exist. Ask to be added to its team.`,
    };
  }
  return {
    title: "Waiting for team access",
    description: `You are a member of ${organizationName}, but not of any team yet, so there is no project to open. Ask to be added to a team.`,
  };
}

export function TeamAccessWaiting(props: TeamAccessWaitingProps) {
  const { organizationName, projectSlug } = props;
  const request = <AccessRequest {...props} />;
  if (!projectSlug || !hasPersonalProjectSlugForm(projectSlug)) return request;
  return (
    <PersonalAddressRefusal
      organizationName={organizationName}
      projectSlug={projectSlug}
      withOverseerAccessOn={request}
    />
  );
}

function AccessRequest({
  organizationName,
  onCheckAccess,
  projectSlug,
  showsHomeLink = true,
}: TeamAccessWaitingProps) {
  const host = useOrganizationHost();
  const access = useTeamAccessRequest({ projectSlug });
  const { title, description } = wording({ organizationName, projectSlug });

  return (
    <Dialog
      open
      onClose={() => void 0}
      title={title}
      size="md"
      placement="center"
      dismissible={false}
      initialFocus="primary"
      description={description}
      note={
        <HStack gap={2}>
          <Button size="sm" variant="ghost" onClick={() => host.signOut()}>
            Sign out
          </Button>
          {showsHomeLink && (
            <Button size="sm" asChild variant="ghost">
              <Link unstyled href="/">
                Back to home
              </Link>
            </Button>
          )}
        </HStack>
      }
      secondaryAction={{ label: "Check access", onClick: onCheckAccess }}
      primaryAction={{
        label: "Request access",
        onClick: () => void access.send(),
        loading: access.isSending,
        ...(access.canRequest ? {} : { disabledReason: "Your organization is still loading" }),
      }}
    >
      <VStack align="stretch" gap={3}>
        <AccessStateIcon kind="permission" compact />
        <Text color="fg.muted" fontSize="sm">
          You’re signed in to {organizationName}.
        </Text>
        {access.contacts && <WhomToAsk contacts={access.contacts} />}
      </VStack>
    </Dialog>
  );
}

/** The support contact first, as the organization wrote it, then its administrators. */
function WhomToAsk({ contacts }: { contacts: TeamAccessContacts }) {
  const administrators = contacts.administrators.map(({ name, email }) =>
    email && email !== name ? `${name} (${email})` : name,
  );
  if (!contacts.supportContact && administrators.length === 0) return null;
  return (
    <VStack align="stretch" gap={1} data-testid="team-access-contacts">
      <Text fontSize="sm" fontWeight="medium">
        Who to ask
      </Text>
      {contacts.supportContact && (
        <Text fontSize="sm">
          Your organization&apos;s support contact: {contacts.supportContact}
        </Text>
      )}
      {administrators.length > 0 && (
        <Text fontSize="sm">
          {administrators.length === 1 ? "Admin" : "Admins"}: {administrators.join(", ")}
        </Text>
      )}
    </VStack>
  );
}

export default TeamAccessWaiting;
