/**
 * An address of the form every personal project gets, to a reader it opens nothing for. Nobody is
 * given such a project by asking an admin, so nobody is named and nothing can be requested.
 * Spec: modules/organization/specs/team-access-waiting.feature
 */
import { AccessStateIcon } from "@langwatch/design-system/access-state";
import { Dialog } from "@langwatch/design-system/dialog";
import { Text, VStack } from "@langwatch/design-system/primitives";
import {
  PERSONAL_PROJECT_PRIVATE_DESCRIPTION,
  PERSONAL_PROJECT_PRIVATE_TITLE,
} from "@langwatch/project-contract";
import type { ReactNode } from "react";

import { useRefusedAddressPrivacy } from "../../behavior/use-refused-address-privacy.ts";
import { useOrganizationHost } from "../../model/organization-host.ts";

export function PersonalAddressRefusal({
  organizationName,
  projectSlug,
  withOverseerAccessOn,
}: {
  organizationName: string;
  projectSlug: string;
  /** The page any refused address gets, kept while overseer access is on. */
  withOverseerAccessOn: ReactNode;
}) {
  const host = useOrganizationHost();
  const privacy = useRefusedAddressPrivacy({ projectSlug });

  if (privacy === undefined) return null;
  if (privacy && !privacy.areAdminsClosedOut) return <>{withOverseerAccessOn}</>;

  // Told apart only for a reader whose role or grant would otherwise open the project.
  const { title, description } = privacy?.isClosed
    ? {
        title: PERSONAL_PROJECT_PRIVATE_TITLE,
        description: PERSONAL_PROJECT_PRIVATE_DESCRIPTION,
      }
    : {
        title: "You don't have access to this project",
        description: `The project “${projectSlug}” is not open to you, or it does not exist.`,
      };
  return (
    <Dialog
      open
      onClose={() => void 0}
      title={title}
      description={description}
      size="md"
      placement="center"
      dismissible={false}
      initialFocus="primary"
      secondaryAction={{ label: "Sign out", onClick: () => host.signOut() }}
      primaryAction={{
        label: "Back to home",
        href: "/",
        onNavigate: ({ href }) => host.navigate(href),
      }}
    >
      <VStack align="stretch" gap={3}>
        <AccessStateIcon kind="permission" compact />
        <Text color="fg.muted" fontSize="sm">
          You’re signed in to {organizationName}.
        </Text>
      </VStack>
    </Dialog>
  );
}
