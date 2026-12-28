import { showErrorToast } from "@langwatch/browser-host/errors";
import { toaster } from "@langwatch/browser-host/toaster";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Alert, Button, Text, VStack } from "@langwatch/design-system/primitives";
import { evaluatorClient } from "@langwatch/evaluator-client";

import {
  type WorkflowVersionNotice as Notice,
  workflowVersionNoticeCopy,
} from "../../../model/workflow-version-notice.ts";

/** Offers to keep a workflow evaluator on one workflow version, and says when it misses one. */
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
  const handlers = {
    onSuccess: () => {
      void utils.evaluators.getById.invalidate({ id: evaluatorId, projectId });
      void utils.evaluators.getAll.invalidate({ projectId });
      void utils.evaluators.listVersions.invalidate({ projectId, evaluatorId });
      toaster.create({ title: "Evaluator updated", type: "success", duration: 5000 });
    },
    onError: (error: unknown) => {
      // A refusal can mean the workflow publishes another version now: read the notice again.
      void utils.evaluators.getById.invalidate({ id: evaluatorId, projectId });
      showErrorToast({ error, fallbackTitle: "Couldn't update the evaluator" });
    },
  };
  const useVersion = evaluatorClient.evaluators.useWorkflowVersion.useMutation(handlers);
  const followLatest = evaluatorClient.evaluators.followLatestWorkflowVersion.useMutation(handlers);
  if (notice.kind === "none") return null;
  const copy = workflowVersionNoticeCopy(notice);
  const pinned = notice.kind === "pinned";
  const pending = useVersion.isPending || followLatest.isPending;
  const publishedId = notice.publishedId;
  const pinPublished = () => {
    if (publishedId)
      useVersion.mutate({ id: evaluatorId, projectId, workflowVersionId: publishedId });
  };

  return (
    <VStack align="stretch" gap={3}>
      <VStack align="stretch" gap={1}>
        <Checkbox
          checked={pinned}
          disabled={pending}
          onChange={() =>
            pinned ? followLatest.mutate({ id: evaluatorId, projectId }) : pinPublished()
          }
          data-testid="workflow-version-pin"
        >
          {copy.pin}
        </Checkbox>
        <Text fontSize="sm" color="fg.muted" paddingLeft={6}>
          {copy.helper}
        </Text>
      </VStack>
      {copy.alert && (
        <Alert.Root status="info" data-testid="workflow-version-notice">
          <Alert.Indicator />
          <Alert.Content gap={2}>
            <Alert.Title>{copy.alert.title}</Alert.Title>
            <Alert.Description>{copy.alert.description}</Alert.Description>
            <Button
              size="xs"
              variant="outline"
              alignSelf="flex-start"
              loading={useVersion.isPending}
              disabled={pending}
              onClick={pinPublished}
              data-testid="workflow-version-notice-use"
            >
              {copy.alert.action}
            </Button>
          </Alert.Content>
        </Alert.Root>
      )}
    </VStack>
  );
}
