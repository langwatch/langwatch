import type { ProjectPersonalPrivacy } from "@langwatch/project-contract";

import { navigationApi } from "./navigation-api.ts";
import { type OtherPersonsProject, useOtherPersonsProject } from "./use-other-persons-project.ts";

/**
 * What the server says of a personal project that is not the reader's: undefined until it answers,
 * null when it cannot. The screens then stay as they are; each read inside is refused by itself.
 * With no such project in view nothing is asked.
 */
export function usePersonalProjectPrivacy(
  project: Pick<OtherPersonsProject, "organizationId" | "projectId"> | null,
): ProjectPersonalPrivacy | null | undefined {
  const query = navigationApi.project.personalPrivacy.useQuery(
    { organizationId: project?.organizationId ?? "", projectId: project?.projectId },
    { enabled: project !== null, retry: false, refetchOnWindowFocus: false },
  );
  return query.data ?? (query.isError ? null : undefined);
}

/**
 * Whether the bars around the page ask for nothing of the project in view: it is somebody else's
 * personal one, and closed to the reader or not yet known to be open.
 */
export function useIsProjectWithheld(): boolean {
  const project = useOtherPersonsProject();
  const privacy = usePersonalProjectPrivacy(project);
  return project !== null && (privacy === undefined || privacy?.isClosed === true);
}
