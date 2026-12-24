import { api } from "./organization-api.ts";
import { useShowErrorToast } from "./organization-feedback.ts";

/**
 * Whether the organization's admins have overseer access, or who asked for it, and asking for it.
 * Spec: modules/organization/specs/overseer-access-request.feature
 */
export function useOverseerAccess({ organizationId }: { organizationId: string }) {
  const showErrorToast = useShowErrorToast();
  const utils = api.useUtils();
  const access = api.overseerAccess.status.useQuery({ organizationId });
  const request = api.overseerAccess.request.useMutation();

  /** Answers whether the request went through. */
  const send = async ({ reason }: { reason: string }): Promise<boolean> => {
    const written = reason.trim();
    try {
      const answer = await request.mutateAsync({
        organizationId,
        ...(written ? { reason: written } : {}),
      });
      utils.overseerAccess.status.setData({ organizationId }, answer);
      return true;
    } catch (error) {
      showErrorToast({ error, fallbackTitle: "Couldn't request overseer access" });
      return false;
    }
  };

  return {
    access: access.data,
    isFailed: access.isError && !access.data,
    isRetrying: access.isFetching,
    retry: () => void access.refetch(),
    isSending: request.isPending,
    send,
  };
}
