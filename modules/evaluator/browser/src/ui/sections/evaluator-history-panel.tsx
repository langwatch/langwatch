/**
 * Who changed this evaluator, and when: the `evaluatorHistory` drawer, opened
 * with `drawer.evaluatorId` and `drawer.evaluatorName` like main's.
 */

import { useDrawer } from "@langwatch/browser-host/drawer";
import { Drawer } from "@langwatch/design-system/drawer";

import { useEvaluatorHistory } from "../../behavior/use-evaluator-history.ts";
import { useEvaluatorHost } from "../../model/evaluator-host.ts";
import { EvaluatorHistoryContent } from "./evaluator-history-content.tsx";

/** What a caller hands evaluator's history drawer. */
export type EvaluatorHistoryPanelProps = { evaluatorId: string; evaluatorName: string };

export function EvaluatorHistoryPanel({ evaluatorId, evaluatorName }: EvaluatorHistoryPanelProps) {
  const { closeDrawer } = useDrawer();
  const { projectId } = useEvaluatorHost().scope();
  const history = useEvaluatorHistory({ projectId, evaluatorId });

  return (
    <Drawer
      onClose={closeDrawer}
      title={`${evaluatorName} history`}
      {...(history.hasVersions
        ? { headerAction: { label: "Deploy", onClick: () => history.setIsDeployOpen(true) } }
        : {})}
    >
      <EvaluatorHistoryContent history={history} evaluatorName={evaluatorName} />
    </Drawer>
  );
}
