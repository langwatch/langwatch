import { listEvaluatorTemplates } from "../langwatch-api-evaluators.ts";
import { applyMonitorTemplates, listTemplateSpanNames } from "../langwatch-api-monitors.ts";
import { LangWatchApiError } from "../langwatch-api.ts";
import { modelWarningLines } from "../model-warnings.ts";
import { monitorToolError, monitorToolText, type MonitorToolResult } from "./create-monitor.ts";
import { monitorLevelLabel } from "./format-monitor.ts";

/** Handles platform_list_monitor_templates: the templates, and the span names some of them need. */
export async function handleListMonitorTemplates(): Promise<MonitorToolResult> {
  const [templates, listed] = await Promise.all([
    listEvaluatorTemplates(),
    // Most templates need no span, so the list is shown without the names too.
    listTemplateSpanNames().catch(() => null),
  ]);
  const spans = listed?.names.map(({ name }) => name).join(", ") || "none";
  return monitorToolText(
    [
      `${templates.length} templates. Turn one on with platform_apply_monitor_template.`,
      ...templates.map(
        ({ id, name, level, question, span }) =>
          `- ${id}: ${name} (${monitorLevelLabel(level)}${span ? ", needs span" : ""}). ${question}`,
      ),
      listed
        ? `Tool spans of the last 7 days, for span: ${spans}`
        : "The tool spans, for span, could not be read. Try again later.",
    ].join("\n"),
  );
}

/** What to call next for the refusals the agent can answer. */
const HINTS: Record<string, string> = {
  monitor_template_needs_span:
    "Send span with a tool span name from platform_list_monitor_templates.",
  evaluator_template_not_found: "See the ids with platform_list_monitor_templates.",
};

/** Handles platform_apply_monitor_template: an evaluator and a running online evaluation. */
export async function handleApplyMonitorTemplate(params: {
  templateId: string;
  span?: string;
  models?: { llmJudge?: string; decision?: string };
}): Promise<MonitorToolResult> {
  const { templateId, span, models } = params;
  let applied: Awaited<ReturnType<typeof applyMonitorTemplates>>;
  try {
    applied = await applyMonitorTemplates({
      templates: [{ templateId, ...(span ? { span } : {}) }],
      ...(models ? { models } : {}),
    });
  } catch (error) {
    const hint = error instanceof LangWatchApiError ? HINTS[error.code ?? ""] : undefined;
    if (!hint || !(error instanceof Error)) throw error;
    return monitorToolError(`${error.message} ${hint}`);
  }
  return monitorToolText(
    [
      ...applied.created.flatMap(({ name, monitorId, evaluatorId }) => [
        `"${name}" is on (monitor: ${monitorId}, evaluator: ${evaluatorId}).`,
        `Read it, and its daily cap if it calls a model, with platform_get_monitor. To switch it off, call platform_update_monitor with id "${monitorId}" and enabled false.`,
      ]),
      ...modelWarningLines(applied),
    ].join("\n"),
  );
}
