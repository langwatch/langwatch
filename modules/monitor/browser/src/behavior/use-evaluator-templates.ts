/**
 * The evaluator templates the gallery lists, the tool span names a template's span is picked
 * from, and Turn on: one request for every ticked template. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { templateNeedsSpan, type EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { useState } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import {
  templateEditorHrefOf,
  turnOnPlanOf,
  needsSpanLineOf,
  turnedOnTitleOf,
} from "../model/online-evaluation-templates.ts";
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

/** Where Turn on stands; a refusal is held until the next press. */
export type TurnOnState =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "turning_on" }>
  | Readonly<{ status: "failed"; error: unknown }>;

/**
 * Turn on for the ticked templates. A template whose span is one name the project sent is
 * filled with it; one alone with none or several opens in the editor; alongside others it is
 * left out and named in the notice. Success opens the list, a refusal keeps the selection.
 */
export function useTurnOnTemplates({
  projectId,
  projectSlug,
}: {
  projectId: string;
  projectSlug: string;
}) {
  const host = useMonitorHost();
  const utils = monitorApi.useUtils();
  const apply = monitorApi.monitors.applyTemplates.useMutation();
  const [state, setState] = useState<TurnOnState>({ status: "idle" });
  const listHref = `/${projectSlug}/online-evaluations`;

  const turnOn = async (ticked: readonly EvaluatorTemplate[]): Promise<void> => {
    if (ticked.length === 0 || state.status === "turning_on") return;
    setState({ status: "turning_on" });
    try {
      const readsSpan = ticked.some((template) => templateNeedsSpan(template));
      const spanNames = readsSpan
        ? (await utils.monitors.templateSpanNames.fetch({ projectId })).names
        : [];
      const plan = turnOnPlanOf({ ticked, spanNames });
      const [first] = plan.needsSpan;
      if (plan.picks.length === 0 && first) {
        setState({ status: "idle" });
        host.navigate(templateEditorHrefOf({ listHref, templateId: first.id }));
        return;
      }
      const result = await apply.mutateAsync({ projectId, templates: [...plan.picks] });
      void utils.monitors.getAllForProject.invalidate({ projectId });
      setState({ status: "idle" });
      const description = needsSpanLineOf(plan.needsSpan);
      host.succeeded({
        title: turnedOnTitleOf(result.created.length),
        ...(description ? { description } : {}),
      });
      host.navigate(listHref);
    } catch (error) {
      setState({ status: "failed", error });
    }
  };

  return { state, turnOn };
}
