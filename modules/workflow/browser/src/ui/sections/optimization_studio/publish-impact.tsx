import { Alert, Button, HStack, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { SmallLabel } from "@langwatch/design-system/small-label";

import { useWorkflowPublishImpact } from "../../../behavior/use-workflow-publish-impact.ts";
import type {
  PublishImpactEntry,
  PublishImpactKind,
  PublishImpactPinnedEntry,
} from "../../../model/workflow-publish-impact.ts";

const KIND_LABEL: Record<PublishImpactKind, string> = {
  online_evaluation: "Online evaluation",
  guardrail: "Guardrail",
};

function ImpactRow({ entry, note }: { entry: PublishImpactEntry; note?: string }) {
  return (
    <HStack width="full" gap={3} data-testid={`publish-impact-${entry.key}`}>
      <Text textStyle="sm" fontWeight="medium" truncate>
        {entry.name}
      </Text>
      <Text textStyle="xs" color="fg.muted" flexShrink={0}>
        {KIND_LABEL[entry.kind]}
      </Text>
      {note && (
        <Text textStyle="xs" color="fg.muted" marginLeft="auto" flexShrink={0}>
          {note}
        </Text>
      )}
    </HStack>
  );
}

function stayNote(entry: PublishImpactPinnedEntry): string | undefined {
  return entry.staysOn ? `Stays on version ${entry.staysOn}` : undefined;
}

/** Lists the online evaluations and guardrails a publish changes, and the pinned ones it leaves. */
export function PublishImpact({
  workflowId,
  projectId,
  workflowVersions,
}: {
  workflowId: string | undefined;
  projectId: string | undefined;
  workflowVersions: readonly { id: string; version: string }[];
}) {
  const { data, isLoading, isError, retry } = useWorkflowPublishImpact({
    workflowId,
    projectId,
    workflowVersions,
  });
  if (isError) {
    return (
      <Alert.Root status="warning" data-testid="publish-impact-error">
        <Alert.Indicator />
        <Alert.Content gap={2}>
          <Alert.Description>
            Couldn't check which online evaluations and guardrails this publish changes.
          </Alert.Description>
          <Button
            size="xs"
            variant="outline"
            alignSelf="flex-start"
            onClick={retry}
            data-testid="publish-impact-retry"
          >
            Retry
          </Button>
        </Alert.Content>
      </Alert.Root>
    );
  }
  if (isLoading) {
    return (
      <HStack gap={2} data-testid="publish-impact-loading">
        <Spinner size="xs" />
        <Text textStyle="sm" color="fg.muted">
          Checking online evaluations and guardrails
        </Text>
      </HStack>
    );
  }
  if (!data || (data.changes.length === 0 && data.unaffected.length === 0)) return null;

  return (
    <VStack align="stretch" width="full" gap={4} data-testid="publish-impact">
      {data.changes.length > 0 && (
        <VStack align="stretch" gap={2} data-testid="publish-impact-changes">
          <SmallLabel color="fg.muted">
            Publishing changes these online evaluations and guardrails
          </SmallLabel>
          {data.changes.map((entry) => (
            <ImpactRow key={entry.key} entry={entry} />
          ))}
        </VStack>
      )}
      {data.unaffected.length > 0 && (
        <VStack align="stretch" gap={2} data-testid="publish-impact-unaffected">
          <SmallLabel color="fg.muted">Not affected</SmallLabel>
          {data.unaffected.map((entry) => (
            <ImpactRow key={entry.key} entry={entry} note={stayNote(entry)} />
          ))}
        </VStack>
      )}
    </VStack>
  );
}
