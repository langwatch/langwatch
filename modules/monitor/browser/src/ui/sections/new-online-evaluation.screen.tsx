import { Box, Skeleton } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
/**
 * `/:project/online-evaluations/new`: the editor on a new evaluation, unsaved, from a template
 * (`?template=&span=`), Langy's proposal (`?proposal=`) or a saved evaluator (`?evaluator=`).
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";

import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import {
  useEvaluatorTemplates,
  useSavedEvaluators,
} from "../../behavior/use-evaluator-templates.ts";
import { heldProposalOf } from "../../model/evaluation-proposal-handoff.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  proposalStartOf,
  savedEvaluatorStartOf,
  templateDecisionModelOf,
  templateStartOf,
  TOPIC_CLUSTERING_START,
  TOPIC_CLUSTERING_TEMPLATE_ID,
  type TemplateStart,
} from "../../model/online-evaluation-templates.ts";
import { OnlineEvaluationEditor } from "./online-evaluation-editor.tsx";

type EditorScope = Readonly<{ projectId: string; projectSlug: string }>;

/** The editor on a start whose judge runs on a decision model, once that model is known. */
function DecisionStartEditor({
  projectId,
  projectSlug,
  isDecision,
  startOf,
}: EditorScope & {
  isDecision: boolean;
  startOf: (decisionModel: string) => TemplateStart;
}) {
  const models = useDecisionModels({ projectId, enabled: isDecision });
  if (isDecision && models.status === "loading") {
    return <Skeleton height="240px" margin={4} data-testid="template-editor-loading" />;
  }
  const decisionModel = templateDecisionModelOf(models.status === "ready" ? models.models : []);
  return (
    <OnlineEvaluationEditor
      projectId={projectId}
      projectSlug={projectSlug}
      start={startOf(decisionModel)}
    />
  );
}

function TemplateEditor({
  template,
  span,
  ...scope
}: EditorScope & { template: EvaluatorTemplate; span: string | undefined }) {
  return (
    <DecisionStartEditor
      {...scope}
      isDecision={template.judge.engine === "decision"}
      startOf={(decisionModel) => templateStartOf({ template, span, decisionModel })}
    />
  );
}

/**
 * Reads the templates for the one the address names: an unknown id opens a blank editor, a
 * failed read offers Retry.
 */
function FromTemplate({
  templateId,
  span,
  ...scope
}: EditorScope & { templateId: string; span: string | undefined }) {
  const templates = useEvaluatorTemplates({ projectId: scope.projectId });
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
  if (!template) return <OnlineEvaluationEditor {...scope} />;
  return <TemplateEditor key={template.id} {...scope} template={template} span={span} />;
}

/** What Langy proposed, held in this tab; an id it does not hold opens a blank editor. */
function FromProposal({ proposalId, ...scope }: EditorScope & { proposalId: string }) {
  const proposal = heldProposalOf(proposalId);
  if (!proposal) return <OnlineEvaluationEditor {...scope} />;
  return (
    <DecisionStartEditor
      {...scope}
      isDecision={proposal.judge.engine === "decision"}
      startOf={(decisionModel) => proposalStartOf({ proposal, decisionModel })}
    />
  );
}

/** A saved evaluator the address names; one the editor cannot write opens a blank editor. */
function FromSavedEvaluator({ evaluatorId, ...scope }: EditorScope & { evaluatorId: string }) {
  const saved = useSavedEvaluators({ projectId: scope.projectId });
  if (!saved.entries && saved.isError) {
    return (
      <Box margin={4}>
        <HandledErrorAlert error={saved.error} onRetry={saved.refetch} />
      </Box>
    );
  }
  if (!saved.entries) {
    return <Skeleton height="240px" margin={4} data-testid="template-editor-loading" />;
  }
  const entry = saved.entries.find((candidate) => candidate.id === evaluatorId);
  if (!entry) return <OnlineEvaluationEditor {...scope} />;
  return <OnlineEvaluationEditor {...scope} start={savedEvaluatorStartOf(entry)} />;
}

export default function NewOnlineEvaluationScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const { template, span, proposal, evaluator } = host.route().query;

  if (!projectId || !projectSlug) return null;
  const scope = { projectId, projectSlug };
  if (template === TOPIC_CLUSTERING_TEMPLATE_ID) {
    return <OnlineEvaluationEditor {...scope} start={TOPIC_CLUSTERING_START} />;
  }
  if (template) {
    return (
      <FromTemplate
        key={`${template}:${span ?? ""}`}
        {...scope}
        templateId={template}
        span={span}
      />
    );
  }
  if (proposal) return <FromProposal key={proposal} {...scope} proposalId={proposal} />;
  if (evaluator) {
    return <FromSavedEvaluator key={evaluator} {...scope} evaluatorId={evaluator} />;
  }
  return <OnlineEvaluationEditor {...scope} />;
}
