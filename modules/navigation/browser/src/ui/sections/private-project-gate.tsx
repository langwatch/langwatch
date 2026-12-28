import { Box } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import type { ReactNode } from "react";

import {
  type OtherPersonsProject,
  useOtherPersonsProject,
} from "../../behavior/use-other-persons-project.ts";
import { usePersonalProjectPrivacy } from "../../behavior/use-personal-project-privacy.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import { PrivateProjectNotice } from "../blocks/private-project-notice.tsx";

/**
 * Around every page. One of somebody else's personal project (ADR-272) is mounted only once it is
 * known to be open, so a closed one draws nothing of the project and asks for none of its data.
 */
export function PrivateProjectGate({ children }: { children: ReactNode }) {
  const project = useOtherPersonsProject();
  if (!project) return <>{children}</>;
  return (
    <OtherPersonsPage key={project.projectId} project={project}>
      {children}
    </OtherPersonsPage>
  );
}

function OtherPersonsPage({
  project: { organizationId, projectId },
  children,
}: {
  project: OtherPersonsProject;
  children: ReactNode;
}) {
  const host = useNavigationHost();
  const privacy = usePersonalProjectPrivacy({ organizationId, projectId });

  if (privacy === undefined) {
    return (
      <Box width="full" padding={6}>
        <SkeletonRows rows={6} label="Loading project" />
      </Box>
    );
  }
  if (privacy?.isClosed) {
    return <PrivateProjectNotice onLeave={() => host.navigate("/")} />;
  }
  return <>{children}</>;
}
