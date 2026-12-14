/**
 * `/:project/online-evaluations/new`: the online evaluation editor on a new evaluation. The
 * screen declares release_online_evaluations_editor, so off it is not found.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { useMonitorHost } from "../../model/monitor-host.ts";
import { OnlineEvaluationEditor } from "./online-evaluation-editor.tsx";

export default function NewOnlineEvaluationScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();

  if (!projectId || !projectSlug) return null;
  return <OnlineEvaluationEditor projectId={projectId} projectSlug={projectSlug} />;
}
