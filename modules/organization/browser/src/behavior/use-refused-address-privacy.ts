import type { ProjectPersonalPrivacy } from "@langwatch/project-contract";

import { useOrganizationHost } from "../model/organization-host.ts";
import { api } from "./organization-api.ts";

/**
 * What may be said of a personal project's address that opens nothing for the reader: undefined
 * until the server answers, null when it cannot. Someone who could not know the project is
 * answered alike whether it exists or not (ADR-272).
 */
export function useRefusedAddressPrivacy({
  projectSlug,
}: {
  projectSlug: string;
}): ProjectPersonalPrivacy | null | undefined {
  const organizationId = useOrganizationHost().scope().organizationId ?? "";
  const privacy = api.project.personalPrivacy.useQuery(
    { organizationId, projectSlug },
    { enabled: organizationId !== "", retry: false, refetchOnWindowFocus: false },
  );
  return privacy.data ?? (privacy.isError ? null : undefined);
}
