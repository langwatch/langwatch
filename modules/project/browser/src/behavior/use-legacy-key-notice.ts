import { homeApi } from "./home-api.ts";

/**
 * Whether this reader is the owner told that the project's own old key was refused, and how to
 * close that notice for good (ADR-002). The server answers due to the owner alone.
 */
export function useLegacyKeyNotice({ projectId }: { projectId: string }): {
  due: boolean;
  close: () => void;
} {
  const utils = homeApi.useUtils();
  const notice = homeApi.project.legacyKeyNotice.useQuery(
    { projectId },
    { enabled: !!projectId, retry: false },
  );
  const close = homeApi.project.closeLegacyKeyNotice.useMutation({
    onSuccess: () => utils.project.legacyKeyNotice.invalidate({ projectId }),
  });

  const closedHere =
    (close.isPending || close.isSuccess) && close.variables?.projectId === projectId;

  return {
    due: !closedHere && notice.data?.due === true,
    close: () => close.mutate({ projectId }),
  };
}
