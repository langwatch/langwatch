/**
 * The evaluator's latest version, where a deploy label holds the evaluation on an older one: a
 * save appends to the latest, so what the editor shows is compared with that one.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { useState } from "react";

import { latestPastLabelOf, type EditOrigin } from "../model/online-evaluation-edit.ts";
import { savedLabelOf } from "../model/online-evaluation-opened-draft.ts";
import { monitorApi } from "./monitor-api.ts";

export function useLatestPastLabel({
  projectId,
  origin,
}: {
  projectId: string;
  origin: EditOrigin | undefined;
}) {
  const utils = monitorApi.useUtils();
  // As the editor opened on it: a label moved since changes nothing of the judge shown.
  const [opened] = useState(origin?.monitor.evaluator?.version ?? undefined);
  const label = savedLabelOf(origin);
  const asked = { projectId, evaluatorId: origin?.evaluatorId ?? "" };
  const { data } = monitorApi.evaluators.listVersions.useQuery(asked, {
    enabled: label !== undefined,
  });
  const latestOf = (read: typeof data) =>
    latestPastLabelOf({
      label,
      opened,
      versions: read?.versions ?? [],
      labels: read?.labels ?? [],
    });
  return {
    latest: latestOf(data),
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
