import {
  getEvaluator,
  listEvaluatorVersions,
  setEvaluatorLabel,
  updateEvaluator,
} from "../langwatch-api-evaluators.ts";

/** Handles platform_list_evaluator_versions: newest first, with the labels on each. */
export async function handleListEvaluatorVersions(params: {
  evaluatorId: string;
}): Promise<string> {
  const { data } = await listEvaluatorVersions(params.evaluatorId);
  return [
    `${data.length} version(s) of ${params.evaluatorId}, newest first:`,
    ...data.map(({ version, labels, commitMessage, createdAt }) => {
      const at = labels.length > 0 ? ` [${labels.join(", ")}]` : "";
      return `- ${version}${at} ${commitMessage ?? "no message"} (${createdAt})`;
    }),
    "Read one with platform_get_evaluator and version, or save it again with platform_restore_evaluator_version.",
  ].join("\n");
}

/** Handles platform_restore_evaluator_version: the old content saved as a new version. */
export async function handleRestoreEvaluatorVersion(params: {
  evaluatorId: string;
  version: number;
  commitMessage?: string;
}): Promise<string> {
  const { evaluatorId, version } = params;
  const old = await getEvaluator(evaluatorId, { version });
  const restored = await updateEvaluator({
    id: evaluatorId,
    config: old.config ?? {},
    commitMessage: params.commitMessage ?? `Restored version ${version}`,
    ...(old.failOn === undefined ? {} : { failOn: old.failOn }),
    ...(old.decisionAsks === undefined ? {} : { decisionAsks: old.decisionAsks }),
  });
  const saved = restored.version ? ` as version ${restored.version}` : "";
  const labels = restored.labels ?? [];
  return [
    `Version ${version} of "${restored.name}" (id: ${restored.id}) is saved again${saved}, now the latest.`,
    ...(labels.length > 0
      ? [
          `Labels did not move: ${labels.map((row) => `${row.label} → ${row.version}`).join(", ")}. Move one with platform_set_evaluator_label.`,
        ]
      : []),
  ].join("\n");
}

/** Handles platform_set_evaluator_label: which version runs where the label is followed. */
export async function handleSetEvaluatorLabel(params: {
  evaluatorId: string;
  label: string;
  version: number;
}): Promise<string> {
  const { evaluatorId, label, version } = params;
  const set = await setEvaluatorLabel({ id: evaluatorId, label, version });
  return `${set.label} now points at version ${set.version} of ${evaluatorId}. Online evaluations that follow this label run it.`;
}
