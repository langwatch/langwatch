/**
 * The evaluator templates the gallery lists, and the tool span names a template's span is picked
 * from in the editor. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { monitorApi } from "./monitor-api.ts";

export function useEvaluatorTemplates({ projectId }: { projectId: string }) {
  return monitorApi.evaluators.listTemplates.useQuery({ projectId });
}

/** The tool span names the project sent in the last 7 days, most sent first. */
export function useTemplateSpanNames({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}) {
  return monitorApi.monitors.templateSpanNames.useQuery({ projectId }, { enabled });
}
