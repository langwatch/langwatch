import { evaluatorClient } from "@langwatch/evaluator-client";

/** What one version of an evaluator runs. */
export type LabelledEvaluatorVersion = { type: string; config: unknown };

/** An evaluator's deploy labels, its newest version and the version each label points at. */
export function useEvaluatorLabelOptions(input: {
  projectId: string | undefined;
  evaluatorId: string | undefined;
}): {
  labels: { label: string; version: number }[];
  latestVersion: number | null;
  /** Undefined for no label, or one that points nowhere: either runs the newest version. */
  versionAt: (label: string | null | undefined) => LabelledEvaluatorVersion | undefined;
  /** Whether what a label points at is not known, because it is being read or could not be. */
  isUnread: boolean;
  isReading: boolean;
  readAgain: () => void;
} {
  const { projectId, evaluatorId } = input;
  const query = evaluatorClient.evaluators.listVersions.useQuery(
    { projectId: projectId ?? "", evaluatorId: evaluatorId ?? "" },
    { enabled: !!projectId && !!evaluatorId },
  );
  return {
    labels: (query.data?.labels ?? []).map(({ label, version }) => ({ label, version })),
    latestVersion: query.data?.versions[0]?.version ?? null,
    versionAt: (label) => {
      const at = query.data?.labels.find((row) => row.label === label);
      return at && query.data?.versions.find(({ version }) => version === at.version);
    },
    isUnread: query.data === undefined,
    isReading: query.isFetching,
    readAgain: () => void query.refetch(),
  };
}
