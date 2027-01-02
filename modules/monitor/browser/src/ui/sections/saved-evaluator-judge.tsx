/**
 * The project's workflow evaluators to pick from, or the evaluator picked, with where it is edited
 * and the version it runs. The evaluation points at it and never writes to it.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { DeployLabelSelect } from "@langwatch/design-system/deploy-label-select";
import {
  Alert,
  Box,
  Button,
  HStack,
  Link,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  type JudgeDraft,
  type SavedEvaluator,
  savedKindOf,
} from "@langwatch/monitor-contract/draft";
import { ExternalLink } from "lucide-react";
import { useEffect } from "react";

import type { ProjectEvaluators } from "../../behavior/use-workflow-evaluators.ts";
import {
  savedEvaluatorHref,
  savedEvaluatorOf,
  savedTileOf,
  type SavedEvaluatorRow,
} from "../../model/online-evaluation-evaluator-picker.ts";
import { EditorRow } from "../elements/editor-row.tsx";
import type { UsesVersion } from "./version-history-dialog.tsx";

/** The evaluator picked: its name, its kind, where it is edited, and which version runs. */
function PickedEvaluator({
  saved,
  projectSlug,
  note,
  onChange,
  uses,
}: {
  saved: SavedEvaluator;
  projectSlug: string;
  /** Why it is shown as it is rather than in the form, for one the evaluation already ran. */
  note: string | undefined;
  /** Absent while there is nothing else to pick here. */
  onChange: (() => void) | undefined;
  uses: UsesVersion;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="saved-evaluator">
      <HStack gap={3} borderWidth="1px" borderColor="border" borderRadius="md" padding={3}>
        <Box flex={1} minWidth={0}>
          <Text textStyle="sm" fontWeight="medium" truncate>
            {saved.name}
          </Text>
          <Text textStyle="xs" color="fg.muted">
            {savedKindOf(saved)}
          </Text>
        </Box>
        <Link
          href={savedEvaluatorHref({ projectSlug, saved })}
          target="_blank"
          rel="noreferrer"
          textStyle="xs"
          data-testid="edit-saved-evaluator"
        >
          {saved.type === "workflow" ? "Open workflow" : "Edit evaluator"}
          <ExternalLink size={12} aria-hidden />
        </Link>
        {onChange && (
          <Button
            size="xs"
            variant="outline"
            onClick={onChange}
            data-testid="change-saved-evaluator"
          >
            Change
          </Button>
        )}
      </HStack>
      {note && (
        <Text textStyle="xs" color="fg.muted" data-testid="saved-evaluator-note">
          {note}
        </Text>
      )}
      {(uses.labels.length > 0 || uses.value !== undefined) && (
        <EditorRow label="Version" testId="saved-evaluator-version">
          <DeployLabelSelect
            aria-label="Uses version"
            value={uses.value}
            onChange={uses.onChange}
            labels={uses.labels}
            latestVersion={uses.latestVersion}
            data-testid="saved-evaluator-label"
          />
        </EditorRow>
      )}
    </VStack>
  );
}

function EvaluatorChoice({
  row,
  onPick,
}: {
  row: SavedEvaluatorRow;
  onPick: (saved: SavedEvaluator) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      height="auto"
      paddingX={3}
      paddingY={2}
      borderRadius="none"
      justifyContent="flex-start"
      fontWeight="normal"
      width="full"
      onClick={() => onPick(savedEvaluatorOf(row))}
      data-testid={`saved-evaluator-choice-${row.id}`}
    >
      <Text truncate>{row.name}</Text>
    </Button>
  );
}

/** The project's workflow evaluators, with why there is none to pick. */
function EvaluatorChoices({
  evaluators,
  onPick,
}: {
  evaluators: ProjectEvaluators;
  onPick: (saved: SavedEvaluator) => void;
}) {
  if (evaluators.isFailed) {
    return (
      <Alert.Root status="error" size="sm" data-testid="saved-evaluators-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Couldn't load this project's evaluators.</Alert.Title>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={evaluators.retry}>
          Retry
        </Button>
      </Alert.Root>
    );
  }
  const { workflows } = evaluators;
  if (!workflows) return <Skeleton height="120px" data-testid="saved-evaluators-loading" />;
  if (workflows.length === 0) {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="saved-evaluators-empty">
        This project has no workflow evaluator.
      </Text>
    );
  }
  return (
    <VStack
      align="stretch"
      gap={0}
      maxHeight="280px"
      overflowY="auto"
      borderWidth="1px"
      borderColor="border"
      borderRadius="md"
      data-testid="saved-evaluators"
    >
      {workflows.map((row) => (
        <EvaluatorChoice key={row.id} row={row} onPick={onPick} />
      ))}
    </VStack>
  );
}

export function SavedEvaluatorJudge({
  projectSlug,
  judge,
  evaluators,
  onChange,
  onStartOver,
  onRead,
  error,
  note,
  uses,
}: {
  projectSlug: string;
  judge: JudgeDraft;
  evaluators: ProjectEvaluators;
  onChange: (judge: JudgeDraft) => void;
  /** Writes a judge of the evaluation's own in the engine the picked evaluator runs. */
  onStartOver: () => void;
  /** The picked evaluator as it is now, once it was edited elsewhere. */
  onRead: (saved: SavedEvaluator) => void;
  error: string | undefined;
  note: string | undefined;
  uses: UsesVersion;
}) {
  const { saved } = judge;
  const pick = (next: SavedEvaluator | null) => onChange({ ...judge, saved: next });
  const listed = saved?.fields ? evaluators.rows?.find((row) => row.id === saved.id) : undefined;
  const latest = listed && savedEvaluatorOf(listed);
  const isStale = latest !== undefined && JSON.stringify(latest) !== JSON.stringify(saved);
  useEffect(() => {
    if (isStale) onRead(latest);
  });
  const hasOthers = !!evaluators.workflows?.some((row) => row.id !== saved?.id);
  // The list holds workflows alone, so a ready-made check has no other to change to.
  const change = saved?.type === "workflow" && hasOthers ? () => pick(null) : undefined;

  return (
    <VStack align="stretch" gap={2} data-testid="saved-evaluator-body">
      {saved ? (
        <PickedEvaluator
          saved={saved}
          projectSlug={projectSlug}
          note={note}
          onChange={savedTileOf(saved) === "specialised" ? change : onStartOver}
          uses={uses}
        />
      ) : (
        <EvaluatorChoices evaluators={evaluators} onPick={pick} />
      )}
      {error && (
        <Text textStyle="sm" color="fg.error" role="alert" data-testid="saved-evaluator-error">
          {error}
        </Text>
      )}
    </VStack>
  );
}
