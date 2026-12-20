import { showErrorToast } from "@langwatch/browser-host/errors";
import { toaster } from "@langwatch/browser-host/toaster";
import { Alert, Button } from "@langwatch/design-system/primitives";
import { evaluatorClient } from "@langwatch/evaluator-client";

import {
  type WorkflowVersionNotice as Notice,
  workflowVersionNoticeCopy,
} from "../../../model/workflow-version-notice.ts";

/** Says which workflow version the evaluator runs when it differs from the published one. */
export function WorkflowVersionNotice({
  notice,
  evaluatorId,
  projectId,
}: {
  notice: Notice;
  evaluatorId: string;
  projectId: string;
}) {
  const utils = evaluatorClient.useUtils();
  const useVersion = evaluatorClient.evaluators.useWorkflowVersion.useMutation({
    onSuccess: () => {
      void utils.evaluators.getById.invalidate({ id: evaluatorId, projectId });
      void utils.evaluators.getAll.invalidate({ projectId });
      void utils.evaluators.listVersions.invalidate({ projectId, evaluatorId });
      toaster.create({ title: "Evaluator updated", type: "success", duration: 5000 });
    },
    onError: (error) => {
      // A refusal can mean the workflow publishes another version now: read the notice again.
      void utils.evaluators.getById.invalidate({ id: evaluatorId, projectId });
      showErrorToast({ error, fallbackTitle: "Couldn't update the evaluator" });
    },
  });
  if (notice.kind === "none") return null;
  const copy = workflowVersionNoticeCopy(notice);

  return (
    <Alert.Root status="info" data-testid="workflow-version-notice">
      <Alert.Indicator />
      <Alert.Content gap={2}>
        <Alert.Title>{copy.title}</Alert.Title>
        <Alert.Description>{copy.description}</Alert.Description>
        <Button
          size="xs"
          variant="outline"
          alignSelf="flex-start"
          loading={useVersion.isPending}
          onClick={() =>
            useVersion.mutate({ id: evaluatorId, projectId, workflowVersionId: notice.publishedId })
          }
          data-testid="workflow-version-notice-use"
        >
          {copy.action}
        </Button>
      </Alert.Content>
    </Alert.Root>
  );
}
