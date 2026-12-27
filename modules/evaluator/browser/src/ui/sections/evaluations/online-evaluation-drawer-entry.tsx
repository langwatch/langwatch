/**
 * What `?drawer.open=onlineEvaluation` opens: the page of the evaluation it names, or the templates
 * when it names none, so a saved link keeps landing on its evaluation.
 * @see modules/evaluator/specs/online-evaluation-drawer-address.feature
 */
import { useDrawerParams } from "@langwatch/browser-host/drawer";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useRouter } from "@langwatch/browser-host/use-router";
import { useEffect } from "react";

export function OnlineEvaluationDrawerEntry({
  open,
  monitorId: named,
}: {
  open?: boolean;
  monitorId?: string;
}) {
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
