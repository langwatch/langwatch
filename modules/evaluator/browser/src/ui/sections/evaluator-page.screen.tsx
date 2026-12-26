/**
 * `/:project/evaluators/new` and `/:project/evaluators/:evaluatorId`: the evaluator editor monitor
 * lends, as it is made of the online evaluation editor's own parts.
 * @see modules/evaluator/specs/evaluator-page.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import { Skeleton } from "@langwatch/design-system/primitives";
import { EvaluatorEditorPageToken } from "@langwatch/monitor-client";

import { useEvaluatorHost } from "../../model/evaluator-host.ts";

export default function EvaluatorPageScreen() {
  const host = useEvaluatorHost();
  const { projectId, projectSlug } = host.scope();
  const { params, query } = host.route();
  if (!projectId || !projectSlug) return null;
  return (
    <Lent
      of={EvaluatorEditorPageToken}
      props={{
        projectId,
        projectSlug,
        evaluatorId: params.evaluatorId,
        templateId: params.evaluatorId === undefined ? query.template : undefined,
      }}
      fallback={<Skeleton height="240px" margin={4} />}
    />
  );
}
