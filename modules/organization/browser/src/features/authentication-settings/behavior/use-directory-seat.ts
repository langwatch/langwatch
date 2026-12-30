import { createModuleApi, type ContractApiMap } from "@langwatch/api/web";
import type { DirectorySeat, organizationTrpc } from "@langwatch/organization-contract";

import type { OrganizationHostApi } from "../../../model/organization-host.ts";

/** The organization's own procedures this card calls, derived from its contract. */
const directorySeatApi = createModuleApi<ContractApiMap<typeof organizationTrpc>>();

/**
 * The seat a SCIM create or a first single sign-on lands on: state and callbacks, never JSX.
 * Spec: specs/licensing/seat-limit-at-provisioning.feature
 */
export function useDirectorySeat({
  host,
  organizationId,
}: {
  host: OrganizationHostApi;
  organizationId: string;
}) {
  const utils = directorySeatApi.useUtils();
  const enabled = host.hasOrganizationPermission("organization:manage");
  const read = directorySeatApi.organization.getDirectorySeat.useQuery(
    { organizationId },
    { enabled },
  );
  const saveMutation = directorySeatApi.organization.saveDirectorySeat.useMutation();

  const save = (directorySeat: DirectorySeat) => {
    saveMutation.mutate(
      { organizationId, directorySeat },
      {
        onSuccess: async () => {
          host.succeeded({
            title: "Saved",
            description:
              directorySeat === "LITE"
                ? "New people from your identity provider join on a Lite Member seat."
                : "New people from your identity provider join on a full seat while one is free.",
          });
          // The answer is the saved value: held as read, so a failed reread leaves no stale seat.
          // A read still in flight began before the save, so it is cancelled before it can land.
          await utils.organization.getDirectorySeat.cancel({ organizationId });
          utils.organization.getDirectorySeat.setData(
            { organizationId },
            { organizationId, directorySeat },
          );
        },
        onError: (error) => host.failed({ error, fallbackTitle: "Couldn't save that setting" }),
      },
    );
  };

  return {
    /** Whether the card belongs on the page at all. */
    show: enabled && read.data !== undefined,
    /** The setting could not be read: the page says so and offers Retry, never a silent gap. */
    loadFailed: enabled && read.data === undefined && read.isError,
    retry: () => void read.refetch(),
    directorySeat: read.data?.directorySeat ?? "FULL",
    saving: saveMutation.isPending,
    save,
  };
}
