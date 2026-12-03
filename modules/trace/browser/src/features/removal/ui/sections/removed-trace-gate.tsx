import { Skeleton, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import { useDrawerProjectId } from "../../../trace-drawer/behavior/use-drawer-project-id.ts";
import { traceRemovalApi } from "../../behavior/trace-removal-api.ts";
import { useCanRemoveTraces, useRestoreTraces } from "../../behavior/use-trace-removal.ts";
import { dataDeletionHref } from "../../model/removal-copy.ts";
import { RemovedTraceState } from "../blocks/removed-trace-state.tsx";

/**
 * The drawer's answer when a trace read comes back empty: an archived or deleted trace says so,
 * with who, when and the erase date; anything else falls through to `fallback`.
 */
export function RemovedTraceGate({
  traceId,
  fallback,
  onClose,
}: {
  traceId: string | undefined;
  fallback: ReactNode;
  onClose: () => void;
}) {
  const projectId = useDrawerProjectId();
  const canRemove = useCanRemoveTraces();
  const restore = useRestoreTraces();
  const removal = traceRemovalApi.traceRemoval.removalState.useQuery(
    { projectId, traceId: traceId ?? "" },
    { enabled: !!projectId && !!traceId },
  );

  if (!traceId || !projectId) return <>{fallback}</>;
  if (removal.isLoading) {
    return (
      <VStack gap={3} padding={8} data-testid="removed-trace-loading">
        <Skeleton height="40px" width="40px" borderRadius="full" />
        <Skeleton height="20px" width="60%" />
        <Skeleton height="14px" width="80%" />
      </VStack>
    );
  }
  const state = removal.data;
  if (!state || state.state === "visible") return <>{fallback}</>;

  if (state.state === "archived") {
    return (
      <RemovedTraceState
        traceId={traceId}
        onClose={onClose}
        trace={{
          state: "archived",
          removedAt: state.removedAt,
          removedByName: state.removedBy?.name ?? null,
          eraseAt: state.eraseAt,
        }}
        canRestore={canRemove}
        restoring={restore.isPending}
        onRestore={() => restore.run({ projectId, traceIds: [traceId] })}
      />
    );
  }
  return (
    <RemovedTraceState
      traceId={traceId}
      onClose={onClose}
      trace={{
        state: "deleted",
        removedAt: state.removedAt,
        requestHref:
          canRemove && state.requestId ? dataDeletionHref({ requestId: state.requestId }) : null,
      }}
      canRestore={false}
      restoring={false}
      onRestore={() => undefined}
    />
  );
}
