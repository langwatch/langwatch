/**
 * What `?drawer.open=onlineEvaluation` opens: the drawer, or the page that took its place where the
 * project has the online evaluation editor, so an old link keeps landing on its evaluation.
 * @see modules/evaluator/specs/online-evaluation-drawer-address.feature
 */
import { useDrawerParams } from "@langwatch/browser-host/drawer";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useRouter } from "@langwatch/browser-host/use-router";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { useEffect } from "react";

import {
  OnlineEvaluationDrawer,
  type OnlineEvaluationDrawerProps,
} from "./online-evaluation-drawer.tsx";

export function OnlineEvaluationDrawerEntry(props: OnlineEvaluationDrawerProps) {
  const isEditorOn = useUiFlags().flag(FrontendFlags.release_online_evaluations_editor);
  if (isEditorOn === undefined) return null;
  return isEditorOn ? <ToEvaluationPage {...props} /> : <OnlineEvaluationDrawer {...props} />;
}

function ToEvaluationPage({ open, monitorId: named }: OnlineEvaluationDrawerProps) {
  const { project } = useOrganizationTeamProject();
  const params = useDrawerParams();
  const router = useRouter();
  const monitorId = named ?? params.monitorId;
  const page = monitorId ? encodeURIComponent(monitorId) : "templates";
  const href = open && project ? `/${project.slug}/online-evaluations/${page}` : undefined;
  useEffect(() => {
    if (href) void router.replace(href);
    // Only a new address moves on again: the router is a new object on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href]);
  return null;
}
