/**
 * `/:project/evaluators/:evaluatorId`: one evaluator's settings or code, with its versions, labels
 * and activity beside them. Behind release_online_evaluations_editor.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { Alert, Box, Button, Skeleton, VStack } from "@langwatch/design-system/primitives";
import { evaluatorClient } from "@langwatch/evaluator-client";
import { useRef } from "react";

import { useEvaluatorHistory } from "../../behavior/use-evaluator-history.ts";
import { useEvaluatorHost } from "../../model/evaluator-host.ts";
import { EvaluatorPageActions, EvaluatorPageFrame } from "../blocks/evaluator-page-frame.tsx";
import { HandledErrorAlert } from "../elements/workflow/studio-host/errors.tsx";
import { EvaluatorHistoryContent } from "./evaluator-history-content.tsx";
import {
  CodeEvaluatorFormBody,
  useCodeEvaluatorForm,
} from "./evaluators/code-evaluator-editor-drawer.tsx";
import {
  EvaluatorEditorBody,
  useEvaluatorEditorController,
} from "./evaluators/evaluator-editor-shared.tsx";

type SavedProps = Readonly<{
  projectId: string;
  listHref: string;
  evaluator: Readonly<{ id: string; name: string; config: unknown }>;
}>;

function crumbsTo(listHref: string) {
  return [{ label: "Evaluators", href: listHref }];
}

/** The way back to the list from settings, which asks about unsaved changes first. */
function crumbsLeaving({ listHref, onLeave }: { listHref: string; onLeave: () => void }) {
  return crumbsTo(listHref).map((crumb) => ({ ...crumb, onLeave }));
}

function HistorySide({ projectId, evaluator }: Omit<SavedProps, "listHref">) {
  const history = useEvaluatorHistory({ projectId, evaluatorId: evaluator.id });
  return (
    <Box position="relative" data-testid="evaluator-page-history">
      {history.hasVersions && (
        <Button
          size="xs"
          variant="outline"
          position="absolute"
          top="-6px"
          right={0}
          onClick={() => history.setIsDeployOpen(true)}
        >
          Deploy
        </Button>
      )}
      <EvaluatorHistoryContent history={history} evaluatorName={evaluator.name} />
    </Box>
  );
}

/** A save adds a version and an activity row, so both are read again. */
function useReadHistoryAgain({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string;
}) {
  const utils = evaluatorClient.useUtils();
  return () => {
    void utils.evaluators.listVersions.invalidate({ projectId, evaluatorId });
    void utils.evaluators.getHistory.invalidate({ projectId, evaluatorId });
  };
}

function SettingsPage({ projectId, listHref, evaluator }: SavedProps) {
  const host = useEvaluatorHost();
  const readHistoryAgain = useReadHistoryAgain({ projectId, evaluatorId: evaluator.id });
  const controller = useEvaluatorEditorController({
    isOpen: true,
    isPage: true,
    evaluatorId: evaluator.id,
    onClose: () => host.navigate(listHref),
    onSave: () => {
      readHistoryAgain();
      host.succeeded({ title: "Evaluator saved" });
      return true;
    },
  });
  return (
    <EvaluatorPageFrame
      crumbs={crumbsLeaving({ listHref, onLeave: controller.handleClose })}
      title={evaluator.name}
      side={<HistorySide projectId={projectId} evaluator={evaluator} />}
      actions={
        <EvaluatorPageActions
          saveLabel="Save Changes"
          onSave={controller.handleSave}
          onCancel={controller.handleClose}
          isSaving={controller.isSaving}
          isLoading={controller.isLoadingEvaluator}
          testId="save-evaluator-button"
        />
      }
    >
      <EvaluatorEditorBody controller={controller} />
    </EvaluatorPageFrame>
  );
}

function CodePage({ projectId, listHref, evaluator }: SavedProps) {
  const host = useEvaluatorHost();
  const readHistoryAgain = useReadHistoryAgain({ projectId, evaluatorId: evaluator.id });
  const content = useRef<HTMLDivElement>(null);
  const form = useCodeEvaluatorForm(
    { open: true, isPage: true, evaluatorId: evaluator.id, onSave: readHistoryAgain },
    () => content.current?.querySelector<HTMLInputElement>("input")?.focus(),
  );
  return (
    <EvaluatorPageFrame
      crumbs={crumbsTo(listHref)}
      title={evaluator.name}
      side={<HistorySide projectId={projectId} evaluator={evaluator} />}
      actions={
        <EvaluatorPageActions
          saveLabel="Save changes"
          onSave={form.handleSave}
          onCancel={() => host.navigate(listHref)}
          isSaving={form.isPending}
          isLoading={form.isLoadingEvaluator}
          testId="save-code-evaluator"
        />
      }
    >
      <Box ref={content} paddingX={6} paddingY={4}>
        <CodeEvaluatorFormBody form={form} />
      </Box>
    </EvaluatorPageFrame>
  );
}

export default function EvaluatorDetailsScreen() {
  const host = useEvaluatorHost();
  const { projectId, projectSlug } = host.scope();
  const { evaluatorId } = host.route().params;
  const query = evaluatorClient.evaluators.getById.useQuery(
    { projectId: projectId ?? "", id: evaluatorId ?? "" },
    { enabled: !!projectId && !!evaluatorId },
  );
  if (!projectId || !projectSlug || !evaluatorId) return null;
  const listHref = `/${projectSlug}/evaluators`;

  if (query.data) {
    const page = { projectId, listHref, evaluator: query.data };
    return query.data.type === "code" ? (
      <CodePage key={query.data.id} {...page} />
    ) : (
      <SettingsPage key={query.data.id} {...page} />
    );
  }
  return (
    <EvaluatorPageFrame crumbs={crumbsTo(listHref)} title="Evaluator">
      <Box paddingX={6} paddingY={4}>
        {query.isLoading && (
          <VStack align="stretch" gap={3} data-testid="evaluator-page-loading">
            <Skeleton height="32px" />
            <Skeleton height="160px" />
          </VStack>
        )}
        {query.isError && (
          <HandledErrorAlert error={query.error} onRetry={() => void query.refetch()} />
        )}
        {!query.isLoading && !query.isError && (
          <Alert.Root status="info" data-testid="evaluator-page-missing">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>This evaluator does not exist anymore.</Alert.Title>
            </Alert.Content>
            <Button size="sm" variant="outline" onClick={() => host.navigate(listHref)}>
              See all evaluators
            </Button>
          </Alert.Root>
        )}
      </Box>
    </EvaluatorPageFrame>
  );
}
