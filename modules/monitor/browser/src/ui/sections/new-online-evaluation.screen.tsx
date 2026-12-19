import { Box, Skeleton } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
/**
 * `/:project/online-evaluations/new`: the online evaluation editor on a new evaluation, or on a
 * template when `?template=<id>` (and `&span=<name>`) names one, unsaved. The screen declares
 * release_online_evaluations_editor, so off it is not found.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";

import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import { useEvaluatorTemplates } from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  templateDecisionModelOf,
  templateStartOf,
} from "../../model/online-evaluation-templates.ts";
import { OnlineEvaluationEditor } from "./online-evaluation-editor.tsx";

/** The editor on one template, once the decision model its judge starts on is known. */
function TemplateEditor({
  projectId,
  projectSlug,
  template,
  span,
}: {
  projectId: string;
  projectSlug: string;
  template: EvaluatorTemplate;
  span: string | undefined;
}) {
  const isDecision = template.judge.engine === "decision";
  const models = useDecisionModels({ projectId, enabled: isDecision });
  if (isDecision && models.status === "loading") {
    return <Skeleton height="240px" margin={4} data-testid="template-editor-loading" />;
  }
  const decisionModel = templateDecisionModelOf(models.status === "ready" ? models.models : []);
  return (
    <OnlineEvaluationEditor
      projectId={projectId}
      projectSlug={projectSlug}
      start={templateStartOf({ template, span, decisionModel })}
    />
  );
}

/**
 * Reads the templates for the one the address names: an unknown id opens a blank editor, a
 * failed read offers Retry.
 */
function FromTemplate({
  projectId,
  projectSlug,
  templateId,
  span,
}: {
  projectId: string;
  projectSlug: string;
  templateId: string;
  span: string | undefined;
}) {
  const templates = useEvaluatorTemplates({ projectId });
  if (!templates.data && templates.isError) {
    return (
      <Box margin={4}>
        <HandledErrorAlert error={templates.error} onRetry={() => void templates.refetch()} />
      </Box>
    );
  }
  if (!templates.data) {
    return <Skeleton height="240px" margin={4} data-testid="template-editor-loading" />;
  }
  const template = templates.data.find((candidate) => candidate.id === templateId);
  if (!template) return <OnlineEvaluationEditor projectId={projectId} projectSlug={projectSlug} />;
  return (
    <TemplateEditor
      key={template.id}
      projectId={projectId}
      projectSlug={projectSlug}
      template={template}
      span={span}
    />
  );
}

export default function NewOnlineEvaluationScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const { template, span } = host.route().query;

  if (!projectId || !projectSlug) return null;
  if (template) {
    return (
      <FromTemplate
        key={`${template}:${span ?? ""}`}
        projectId={projectId}
        projectSlug={projectSlug}
        templateId={template}
        span={span}
      />
    );
  }
  return <OnlineEvaluationEditor projectId={projectId} projectSlug={projectSlug} />;
}
