import {
  listEvaluatorVersions,
  restoreEvaluatorVersion,
  setEvaluatorLabel,
} from "../langwatch-api-evaluators.ts";
import { LangWatchApiError } from "../langwatch-api.ts";
import { monitorToolError, monitorToolText, type MonitorToolResult } from "./create-monitor.ts";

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

/** Whether an older LangWatch answered, which has no restore: the refusals of ours are named. */
function isRestoreUnknown(error: unknown): boolean {
  if (!(error instanceof LangWatchApiError) || error.status !== 404) return false;
  return !/^(evaluator|workflow)_/.test(error.code ?? "");
}

/** Handles platform_restore_evaluator_version: the whole old version, back as the newest one. */
export async function handleRestoreEvaluatorVersion(params: {
  evaluatorId: string;
  version: number;
  commitMessage?: string;
}): Promise<MonitorToolResult> {
  const { evaluatorId: id, version, commitMessage } = params;
  let answer: Awaited<ReturnType<typeof restoreEvaluatorVersion>>;
  try {
    answer = await restoreEvaluatorVersion({ id, version, commitMessage });
  } catch (error) {
    if (!isRestoreUnknown(error)) throw error;
    return monitorToolError(
      `this LangWatch cannot restore evaluator versions yet, so nothing was saved. Read the old version with platform_get_evaluator and version ${version}.`,
    );
  }
  const { saved, restoredVersion, evaluator } = answer;
  if (restoredVersion !== version) {
    return monitorToolError(
      `asked for version ${version}, but LangWatch restored version ${restoredVersion}. See what is saved now with platform_list_evaluator_versions.`,
    );
  }
  if (!saved) {
    return monitorToolText(
      `"${evaluator.name}" (id: ${evaluator.id}) is already the same as version ${version}, so nothing was saved.`,
    );
  }
  const now = evaluator.version ? ` as version ${evaluator.version}` : "";
  const labels = (evaluator.labels ?? []).map((row) => `${row.label} → ${row.version}`);
  return monitorToolText(
    [
      `Version ${version} of "${evaluator.name}" (id: ${evaluator.id}) is saved again${now}, now the latest.`,
      ...(labels.length > 0
        ? [`Labels did not move: ${labels.join(", ")}. Move one with platform_set_evaluator_label.`]
        : []),
    ].join("\n"),
  );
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
