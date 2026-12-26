/**
 * The evaluator editor as evaluator's own screens show it: reads the evaluator or the template the
 * address names, and says so when it is gone, unreadable or one only the drawer can edit.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Alert, Box, Button, Skeleton, VStack } from "@langwatch/design-system/primitives";
import type { EvaluatorEditorPageProps } from "@langwatch/monitor-client";
import type { ReactNode } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { useDecisionModels } from "../../behavior/use-decision-models.ts";
import { useEvaluatorTemplates } from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { judgeOfEvaluator } from "../../model/online-evaluation-judge.ts";
import {
  templateDecisionModelOf,
  templateStartOf,
} from "../../model/online-evaluation-templates.ts";
import { EditorCrumbs } from "../elements/editor-crumbs.tsx";
import { EvaluatorEditor } from "./evaluator-editor.tsx";

type Scope = Pick<EvaluatorEditorPageProps, "projectId" | "projectSlug">;

function Frame({
  projectSlug,
  title,
  children,
}: Pick<Scope, "projectSlug"> & { title: string; children: ReactNode }) {
  return (
    <>
      <PageLayout.Header>
        <EditorCrumbs links={[{ href: `/${projectSlug}/evaluators`, label: "Evaluators" }]}>
          <PageLayout.Heading>{title}</PageLayout.Heading>
        </EditorCrumbs>
      </PageLayout.Header>
      <Box paddingX={6} paddingY={6} maxWidth="760px">
        {children}
      </Box>
    </>
  );
}

function Loading({ projectSlug, title }: Pick<Scope, "projectSlug"> & { title: string }) {
  return (
    <Frame projectSlug={projectSlug} title={title}>
      <VStack align="stretch" gap={3} data-testid="evaluator-loading">
        <Skeleton height="32px" />
        <Skeleton height="240px" />
      </VStack>
    </Frame>
  );
}

function Failed({
  projectSlug,
  title,
  words,
  onRetry,
}: Pick<Scope, "projectSlug"> & {
  title: string;
  words: string;
  /** Absent when trying again would answer the same. */
  onRetry?: () => void;
}) {
  return (
    <Frame projectSlug={projectSlug} title={title}>
      <Alert.Root status={onRetry ? "error" : "info"} data-testid="evaluator-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{words}</Alert.Title>
        </Alert.Content>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        )}
      </Alert.Root>
    </Frame>
  );
}

function SavedEvaluatorPage({
  projectId,
  projectSlug,
  evaluatorId,
}: Scope & { evaluatorId: string }) {
  const host = useMonitorHost();
  const evaluator = monitorApi.evaluators.getById.useQuery({ projectId, id: evaluatorId });
  const monitors = monitorApi.monitors.getAllForProject.useQuery({ projectId });
  const title = evaluator.data?.name ?? "Evaluator";
  const isMissing =
    evaluator.data === null ||
    (evaluator.error as { data?: { code?: string } } | null)?.data?.code === "NOT_FOUND";
  if (isMissing) {
    return (
      <Failed
        projectSlug={projectSlug}
        title={title}
        words="This evaluator does not exist anymore."
      />
    );
  }
  if ((!evaluator.data && evaluator.isError) || (!monitors.data && monitors.isError)) {
    return (
      <Failed
        projectSlug={projectSlug}
        title={title}
        words="Couldn't load the evaluator."
        onRetry={() => {
          if (!evaluator.data) void evaluator.refetch();
          if (!monitors.data) void monitors.refetch();
        }}
      />
    );
  }
  if (!evaluator.data || !monitors.data) return <Loading projectSlug={projectSlug} title={title} />;

  const { id, name, type, config, engine, workflowId } = evaluator.data;
  const reading = judgeOfEvaluator({ id, type, config, engine, workflowId: workflowId ?? null });
  if (reading.kind === "read_only") {
    const evaluatorType = (config as { evaluatorType?: string } | null)?.evaluatorType;
    return (
      <Frame projectSlug={projectSlug} title={name}>
        <Alert.Root status="info" data-testid="evaluator-not-here">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>This evaluator is edited in the drawer.</Alert.Title>
          </Alert.Content>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              host.openOverlay({
                drawer: "evaluatorEditor",
                params: { evaluatorId: id, evaluatorType },
              })
            }
          >
            Open the drawer
          </Button>
        </Alert.Root>
      </Frame>
    );
  }
  return (
    <EvaluatorEditor
      key={id}
      projectId={projectId}
      projectSlug={projectSlug}
      saved={{ id, name, judge: reading.judge, base: reading.base }}
      monitors={monitors.data}
    />
  );
}

/** A new evaluator from the template the address names; an unknown id opens a blank one. */
function TemplateEvaluatorPage({
  projectId,
  projectSlug,
  templateId,
}: Scope & { templateId: string }) {
  const templates = useEvaluatorTemplates({ projectId });
  const template = templates.data?.find(({ id }) => id === templateId);
  const isDecision = template?.judge.engine === "decision";
  const models = useDecisionModels({ projectId, enabled: isDecision });
  if (!templates.data && templates.isError) {
    return (
      <Failed
        projectSlug={projectSlug}
        title="New evaluator"
        words="Couldn't load the template."
        onRetry={() => void templates.refetch()}
      />
    );
  }
  if (!templates.data || (isDecision && models.status === "loading")) {
    return <Loading projectSlug={projectSlug} title="New evaluator" />;
  }
  const decisionModel = templateDecisionModelOf(models.status === "ready" ? models.models : []);
  return (
    <EvaluatorEditor
      projectId={projectId}
      projectSlug={projectSlug}
      start={template && templateStartOf({ template, span: undefined, decisionModel })}
      monitors={[]}
    />
  );
}

export function EvaluatorEditorPage({
  projectId,
  projectSlug,
  evaluatorId,
  templateId,
}: EvaluatorEditorPageProps) {
  const scope = { projectId, projectSlug };
  if (evaluatorId)
    return <SavedEvaluatorPage key={evaluatorId} {...scope} evaluatorId={evaluatorId} />;
  if (templateId)
    return <TemplateEvaluatorPage key={templateId} {...scope} templateId={templateId} />;
  return <EvaluatorEditor {...scope} monitors={[]} />;
}
