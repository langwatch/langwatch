/**
 * The evaluator templates the gallery lists, the tool span names a template's span is picked
 * from, and Turn on: one request for every ticked template. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { templateNeedsSpan, type EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { useEffect, useRef, useState } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import {
  templateEditorHrefOf,
  turnOnPlanOf,
  needsSpanLineOf,
  turnedOnTitleOf,
} from "../model/online-evaluation-templates.ts";
import { monitorApi } from "./monitor-api.ts";
import { refreshOnlineEvaluationList } from "./refresh-online-evaluation-list.ts";
import { refreshEvaluatorsLeft } from "./use-evaluators-left.ts";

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

/** The plan for the ticked templates, reading the span names only when one needs a span. */
async function planOf({
  utils,
  projectId,
  ticked,
}: {
  utils: ReturnType<typeof monitorApi.useUtils>;
  projectId: string;
  ticked: readonly EvaluatorTemplate[];
}) {
  const readsSpan = ticked.some((template) => templateNeedsSpan(template));
  const spanNames = readsSpan
    ? (await utils.monitors.templateSpanNames.fetch({ projectId })).names
    : [];
  return turnOnPlanOf({ ticked, spanNames });
}

/** Whether the component is still on screen; a StrictMode remount sets it back to true. */
function useStillMounted(): Readonly<{ current: boolean }> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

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
  // A Turn on still pending when the member leaves the gallery must not pull them back.
  const mounted = useStillMounted();
  const fail = (error: unknown) => {
    if (mounted.current) setState({ status: "failed", error });
  };
  const goTo = (href: string) => {
    if (!mounted.current) return;
    setState({ status: "idle" });
    host.navigate(href);
  };

  // A refused Turn on may have created some of its evaluators, so the count is read again too.
  const applyPicks = async (picks: Awaited<ReturnType<typeof planOf>>["picks"]) => {
    try {
      return await apply.mutateAsync({ projectId, templates: [...picks] });
    } finally {
      refreshEvaluatorsLeft({ allowance: utils.evaluators.getCreationAllowance });
    }
  };

  const turnOn = async (ticked: readonly EvaluatorTemplate[]): Promise<void> => {
    if (ticked.length === 0 || state.status === "turning_on") return;
    setState({ status: "turning_on" });
    try {
      const plan = await planOf({ utils, projectId, ticked });
      const [first] = plan.needsSpan;
      if (plan.picks.length === 0 && first) {
        goTo(templateEditorHrefOf({ listHref, templateId: first.id }));
        return;
      }
      const result = await applyPicks(plan.picks);
      await refreshOnlineEvaluationList({ list: utils.monitors.getAllForProject, projectId });
      const description = needsSpanLineOf(plan.needsSpan);
      host.succeeded({
        title: turnedOnTitleOf(result.created.length),
        ...(description ? { description } : {}),
      });
      goTo(listHref);
    } catch (error) {
      fail(error);
    }
  };

  return { state, turnOn };
}
