/**
 * The dataset and monitor clients the automation sections read, real and over a network the
 * test answers: `dataset.getAll` and `monitors.getAllForProject` give back what the suite names.
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { datasetClient } from "@langwatch/dataset-client";
import { monitorClient } from "@langwatch/monitor-client";
import type { ReactElement } from "react";

export type PeerReads = {
  datasets?: readonly { id: string; name: string }[];
  monitors?: readonly { id: string; name: string }[];
};

function answerPeers(reads: PeerReads) {
  return async ({ path }: UiProcedureCall): Promise<unknown> => {
    if (path === "dataset.getAll") return reads.datasets ?? [];
    if (path === "monitors.getAllForProject") return reads.monitors ?? [];
    throw new Error(`No test answer for ${path}`);
  };
}

/** The element inside both peer clients, answered from `reads` when a query runs. */
export function withPeerReads({
  element,
  reads,
}: {
  element: ReactElement;
  reads: PeerReads;
}): ReactElement {
  const transport = answeringUiTransport(answerPeers(reads));
  const queryClient = createUiQueryClient({ onMutationError: () => undefined });
  return (
    <datasetClient.Provider client={transport} queryClient={queryClient}>
      <monitorClient.Provider client={transport} queryClient={queryClient}>
        {element}
      </monitorClient.Provider>
    </datasetClient.Provider>
  );
}
