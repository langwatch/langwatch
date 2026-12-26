import { listEvaluatorTemplates } from "../langwatch-api-evaluators.ts";
import { applyMonitorTemplates, listTemplateSpanNames } from "../langwatch-api-monitors.ts";
import { monitorToolText, type MonitorToolResult } from "./create-monitor.ts";
import { monitorLevelLabel } from "./format-monitor.ts";

/** Handles platform_list_monitor_templates: the templates, and the span names some of them need. */
export async function handleListMonitorTemplates(): Promise<MonitorToolResult> {
  const [templates, { names }] = await Promise.all([
    listEvaluatorTemplates(),
    listTemplateSpanNames(),
  ]);
  const spans = names.map(({ name }) => name).join(", ");
  return monitorToolText(
    [
      `${templates.length} templates. Turn one on with platform_apply_monitor_template.`,
      ...templates.map(
        ({ id, name, level, question, span }) =>
          `- ${id}: ${name} (${monitorLevelLabel(level)}${span ? ", needs span" : ""}). ${question}`,
      ),
      `Tool spans of the last 7 days, for span: ${spans || "none"}`,
    ].join("\n"),
  );
}

/** Handles platform_apply_monitor_template: an evaluator and a running online evaluation. */
export async function handleApplyMonitorTemplate(params: {
  templateId: string;
  span?: string;
  models?: { llmJudge?: string; decision?: string };
}): Promise<MonitorToolResult> {
  const { templateId, span, models } = params;
  const { created } = await applyMonitorTemplates({
    templates: [{ templateId, ...(span ? { span } : {}) }],
    ...(models ? { models } : {}),
  });
  return monitorToolText(
    created
      .flatMap(({ name, monitorId, evaluatorId }) => [
        `"${name}" is on (monitor: ${monitorId}, evaluator: ${evaluatorId}), with a daily cap of 1 USD.`,
        `Read it with platform_get_monitor. To switch it off, call platform_update_monitor with id "${monitorId}" and enabled false.`,
      ])
      .join("\n"),
  );
}
