/**
 * The evaluator's latest version, where a deploy label holds the evaluation on an older one: a
 * save appends to the latest, so what the editor shows is compared with that one.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { judgeExamplesOf } from "@langwatch/evaluator-contract";
import { useState } from "react";

import { latestPastLabelOf, newestOf, type EditOrigin } from "../model/online-evaluation-edit.ts";
import { monitorApi } from "./monitor-api.ts";

export function useLatestPastLabel({
  projectId,
  origin,
  label,
  shown,
}: {
  projectId: string;
  origin: EditOrigin | undefined;
  /** The label the evaluation follows once saved; absent while it runs another evaluator. */
  label: string | undefined;
  /** The version whose examples are shown: a label moved since changes nothing of them. */
  shown: number | undefined;
}) {
  const utils = monitorApi.useUtils();
  const evaluatorId = origin?.evaluatorId;
  const asked = { projectId, evaluatorId: evaluatorId ?? "" };
  const { data, isFetching } = monitorApi.evaluators.listVersions.useQuery(asked, {
    enabled: evaluatorId !== undefined,
  });
  const [known, setKnown] = useState<ReadonlySet<string> | undefined>(undefined);
  // A cached answer can be older than what was taught in Review since.
  if (data && !isFetching && !known) {
    const ids = judgeExamplesOf(newestOf(data.versions)?.engine).map((it) => it.annotationId);
    setKnown(new Set(ids));
  }
  const latestOf = (read: typeof data) =>
    latestPastLabelOf({
      label,
      opened: shown,
      versions: read?.versions ?? [],
      labels: read?.labels ?? [],
    });
  return {
    latest: latestOf(data),
    /** The examples of the latest version as the editor opened: any other was added since. */
    known: known ?? new Set<string>(),
    /** Whether the latest version is being read again, so what is said of it may be out of date. */
    isReading: label !== undefined && isFetching,
    /** Read again as a save starts: another person may have added a version since. */
    readLatest: async () =>
      label === undefined
        ? undefined
        : latestOf(await utils.evaluators.listVersions.fetch(asked, { staleTime: 0 })),
    refresh: () => {
      if (label !== undefined) void utils.evaluators.listVersions.invalidate(asked);
    },
  };
}
