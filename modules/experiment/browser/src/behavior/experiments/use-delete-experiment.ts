import { isHandledByGlobalHandler } from "@langwatch/browser-host/errors";
import { toaster } from "@langwatch/browser-host/toaster";
import { useQueryClient } from "@tanstack/react-query";

import { experimentApi } from "../experiment-api.ts";
import { narrowedRestKey } from "./read-further-experiment-pages.ts";

/** A cached page without the deleted row, whatever else it holds, so Reset cannot bring it back. */
export function withoutExperiment<
  Page extends { experiments: { id: string }[]; totalHits: number },
>({ page, experimentId }: { page: Page; experimentId: string }): Page {
  const kept = page.experiments.filter((row) => row.id !== experimentId);
  const removed = page.experiments.length - kept.length;
  const totalHits = page.totalHits - removed;
  if (removed === 0) return page;
  return { ...page, experiments: kept, totalHits };
}

/** Deletes an experiment and takes it out of every cached page of the list at once. */
export function useDeleteExperiment({ projectId }: { projectId: string }) {
  const utils = experimentApi.useUtils();
  const queryClient = useQueryClient();
  return experimentApi.experiments.deleteExperiment.useMutation({
    onSuccess: (_, { experimentId }) => {
      // Cached pages are drawn while the list reloads, so the row leaves them first. An input
      // with only the project matches its every page.
      utils.experiments.getAllForEvaluationsList.setQueriesData({ projectId }, {}, (page) =>
        page ? withoutExperiment({ page, experimentId }) : page,
      );
      // The later pages of a search are held apart from the list's own cache.
      queryClient.setQueriesData<{ rows: { id: string }[] }>(
        { queryKey: narrowedRestKey(projectId) },
        (held) => held && { ...held, rows: held.rows.filter((row) => row.id !== experimentId) },
      );
      void utils.experiments.getAllForEvaluationsList.invalidate();
      toaster.create({
        title: "Experiment deleted",
        type: "success",
      });
    },
    onError: (error) => {
      if (isHandledByGlobalHandler(error)) return;
      toaster.create({
        title: "Error deleting experiment",
        description: "Please try again. If the problem persists, contact support.",
        type: "error",
      });
    },
  });
}
