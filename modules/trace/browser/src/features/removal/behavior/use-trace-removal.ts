/**
 * Archive, restore and erase, with the toasts each answers with. The answers live on the mutation,
 * not the call, so Undo and the toasts still work after the drawer or dialog that asked has closed.
 */

import { toaster } from "@langwatch/design-system/toaster";

import { showErrorToast } from "../../../behavior/errors/logic/show-error-toast.ts";
import { api } from "../../../behavior/trace-api.ts";
import { traceRemovalApi } from "../../../behavior/trace-api.ts";
import { useTraceHost } from "../../../behavior/trace-host.ts";
import {
  archivedToast,
  dataDeletionHref,
  erasureFiledToast,
  REMOVE_PERMISSION,
  RESTORED_TOAST,
  RETRY_STARTED_TOAST,
} from "../model/removal-copy.ts";

/** Whether the reader may archive, restore or erase traces in the project in scope. */
export function useCanRemoveTraces(): boolean {
  return useTraceHost().hasPermission(REMOVE_PERMISSION);
}

/** Removal changes what every trace read returns, so the list and the drawer read again. */
function useStaleTraceReads() {
  const traceUtils = api.useUtils();
  const removalUtils = traceRemovalApi.useUtils();
  return () => {
    void traceUtils.traces.list.invalidate();
    void traceUtils.traces.header.invalidate();
    void removalUtils.traceRemoval.removalState.invalidate();
  };
}

function useRestoreMutation() {
  const stale = useStaleTraceReads();
  return traceRemovalApi.traceRemoval.restore.useMutation({
    onSuccess: (answer) => {
      stale();
      toaster.create({
        type: "success",
        title:
          answer.restored === 1
            ? RESTORED_TOAST.title
            : `${answer.restored.toLocaleString("en-US")} traces restored`,
        description: RESTORED_TOAST.description,
      });
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't restore the trace" }),
  });
}

export function useRestoreTraces() {
  const restore = useRestoreMutation();
  return {
    run: ({ projectId, traceIds }: { projectId: string; traceIds: string[] }) =>
      restore.mutate({ projectId, traceIds }),
    isPending: restore.isPending,
  };
}

export function useArchiveTraces() {
  const stale = useStaleTraceReads();
  const restore = useRestoreMutation();
  const archive = traceRemovalApi.traceRemoval.archive.useMutation({
    onSuccess: (answer, selection) => {
      stale();
      toaster.create({
        type: "success",
        ...archivedToast({ count: answer.archived, eraseAt: answer.eraseAt }),
        action: { label: "Undo", onClick: () => restore.mutate(selection) },
      });
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't archive" }),
  });
  return {
    run: ({
      projectId,
      traceIds,
      onDone,
    }: {
      projectId: string;
      traceIds: string[];
      onDone?: () => void;
    }) => archive.mutate({ projectId, traceIds }, { onSuccess: () => onDone?.() }),
    isPending: archive.isPending,
  };
}

export function useRequestErasure() {
  const stale = useStaleTraceReads();
  const host = useTraceHost();
  const canSeeRequests = host.hasPermission(REMOVE_PERMISSION);
  const erase = traceRemovalApi.traceRemoval.requestErasure.useMutation({
    onSuccess: (answer) => {
      stale();
      toaster.create({
        type: "success",
        ...erasureFiledToast({ count: answer.traceCount }),
        ...(canSeeRequests
          ? {
              action: {
                label: "See request",
                onClick: () => host.navigate(dataDeletionHref({ requestId: answer.requestId })),
              },
            }
          : {}),
      });
    },
    onError: (error) =>
      showErrorToast({ error, fallbackTitle: "Couldn't file the erasure request" }),
  });
  return {
    run: ({
      projectId,
      traceIds,
      reference,
      source,
      onDone,
    }: {
      projectId: string;
      traceIds: string[];
      reference: string;
      source: "drawer" | "table";
      onDone?: () => void;
    }) =>
      erase.mutate(
        { projectId, traceIds, source, reference: reference.trim() || undefined },
        { onSuccess: () => onDone?.() },
      ),
    isPending: erase.isPending,
  };
}

/** Retries a failed erasure request; a request that is no longer failed is left alone. */
export function useRetryErasure({ organizationId }: { organizationId: string }) {
  const removalUtils = traceRemovalApi.useUtils();
  const retry = traceRemovalApi.traceRemoval.retryErasure.useMutation({
    onSuccess: () => {
      void removalUtils.traceRemoval.listErasureRequests.invalidate();
      void removalUtils.traceRemoval.getErasureRequest.invalidate();
      toaster.create({ type: "success", ...RETRY_STARTED_TOAST });
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't retry the erasure" }),
  });
  return {
    run: ({ requestId }: { requestId: string }) => retry.mutate({ organizationId, requestId }),
    isPending: retry.isPending,
    pendingRequestId: retry.isPending ? retry.variables?.requestId : undefined,
  };
}
