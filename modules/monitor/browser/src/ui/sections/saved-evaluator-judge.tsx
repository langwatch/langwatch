/**
 * Specialised model's body: the project's evaluators to pick from, or the one picked, with where
 * it is edited and the version it runs. The evaluation points at it and never writes to it.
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
import { SearchInput } from "@langwatch/design-system/search-input";
import {
  type JudgeDraft,
  type SavedEvaluator,
  savedKindOf,
} from "@langwatch/monitor-contract/draft";
import { ExternalLink, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { refreshEvaluatorsLeft } from "../../behavior/use-evaluators-left.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  offeredEvaluatorsOf,
  savedEvaluatorHref,
  savedEvaluatorOf,
  type SavedEvaluatorRow,
} from "../../model/online-evaluation-evaluator-picker.ts";
import { EditorRow } from "../elements/editor-row.tsx";
import type { UsesVersion } from "./version-history-dialog.tsx";

const CREATE_FAILED = "Couldn't load the new evaluator";

/**
 * Opens the create steps over the editor and picks the evaluator they save, unless the member
 * picked something else, or another way to judge, while it was read.
 */
function useCreateEvaluator({
  projectId,
  pickedId,
  inputs,
  onPick,
}: {
  projectId: string;
  pickedId: string | undefined;
  inputs: readonly string[];
  onPick: (saved: SavedEvaluator) => void;
}): () => void {
  const host = useMonitorHost();
  const utils = monitorApi.useUtils();
  // What the form holds by the time the evaluator is read; null once another way to judge is on.
  const current = useRef<{ pickedId: string | undefined; onPick: typeof onPick } | null>(null);
  useEffect(() => {
    current.current = { pickedId, onPick };
    return () => {
      current.current = null;
    };
  });
  const pickCreated = async (id: string) => {
    void utils.evaluators.getAll.invalidate({ projectId });
    refreshEvaluatorsLeft({ allowance: utils.evaluators.getCreationAllowance });
    const before = current.current?.pickedId;
    const row = await utils.evaluators.getById
      .fetch({ projectId, id })
      .catch((error: unknown) => ({ error }));
    const form = current.current;
    if (!form || form.pickedId !== before) return;
    if (row && !("error" in row)) form.onPick(savedEvaluatorOf(row));
    else host.failed({ error: row?.error, fallbackTitle: CREATE_FAILED });
  };
  return () => host.createEvaluator({ inputs, onCreated: (id) => void pickCreated(id) });
}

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
  onChange: () => void;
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
        <Button size="xs" variant="outline" onClick={onChange} data-testid="change-saved-evaluator">
          Change
        </Button>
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
      justifyContent="space-between"
      fontWeight="normal"
      width="full"
      onClick={() => onPick(savedEvaluatorOf(row))}
      data-testid={`saved-evaluator-choice-${row.id}`}
    >
      <Text truncate>{row.name}</Text>
      <Text textStyle="xs" color="fg.muted" flexShrink={0}>
        {savedKindOf(row)}
      </Text>
    </Button>
  );
}

/** The project's evaluators, with why there is none to pick. */
function EvaluatorChoices({
  query,
  search,
  onPick,
}: {
  query: Readonly<{
    data: readonly SavedEvaluatorRow[] | undefined;
    isError: boolean;
    refetch: () => unknown;
  }>;
  search: string;
  onPick: (saved: SavedEvaluator) => void;
}) {
  // A failed refetch keeps the evaluators it had.
  if (query.isError && !query.data) {
    return (
      <Alert.Root status="error" size="sm" data-testid="saved-evaluators-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Couldn't load this project's evaluators.</Alert.Title>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </Alert.Root>
    );
  }
  if (!query.data) return <Skeleton height="120px" data-testid="saved-evaluators-loading" />;
  const offered = offeredEvaluatorsOf({ rows: query.data, search });
  if (offered.length === 0) {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="saved-evaluators-empty">
        {search.trim()
          ? "No evaluator matches this search."
          : "This project has no evaluator to pick yet."}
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
      {offered.map((row) => (
        <EvaluatorChoice key={row.id} row={row} onPick={onPick} />
      ))}
    </VStack>
  );
}

export function SavedEvaluatorJudge({
  projectId,
  projectSlug,
  judge,
  variables,
  onChange,
  onRead,
  error,
  note,
  uses,
}: {
  projectId: string;
  projectSlug: string;
  judge: JudgeDraft;
  /** What the query gives the judge. */
  variables: readonly string[];
  onChange: (judge: JudgeDraft) => void;
  /** The picked evaluator as it is now, once it was edited elsewhere. */
  onRead: (saved: SavedEvaluator) => void;
  error: string | undefined;
  note: string | undefined;
  uses: UsesVersion;
}) {
  const { saved } = judge;
  const [search, setSearch] = useState("");
  // Read again on coming back from another tab, where the evaluator is edited or created.
  const query = monitorApi.evaluators.getAll.useQuery(
    { projectId },
    { enabled: !saved || saved.fields !== undefined, refetchOnWindowFocus: true },
  );
  const pick = (next: SavedEvaluator | null) => onChange({ ...judge, saved: next });
  const create = useCreateEvaluator({
    projectId,
    pickedId: saved?.id,
    inputs: variables,
    onPick: pick,
  });

  const listed = saved?.fields ? query.data?.find((row) => row.id === saved.id) : undefined;
  const latest = listed && savedEvaluatorOf(listed);
  const isStale = latest !== undefined && JSON.stringify(latest) !== JSON.stringify(saved);
  useEffect(() => {
    if (isStale) onRead(latest);
  });

  return (
    <VStack align="stretch" gap={2} data-testid="saved-evaluator-body">
      {saved ? (
        <PickedEvaluator
          saved={saved}
          projectSlug={projectSlug}
          note={note}
          onChange={() => pick(null)}
          uses={uses}
        />
      ) : (
        <>
          <HStack gap={2}>
            <SearchInput
              size="sm"
              containerProps={{ flex: 1 }}
              aria-label="Search evaluators"
              placeholder="Search evaluators"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button size="sm" variant="outline" onClick={create} data-testid="create-evaluator">
              <Plus size={14} /> Create an evaluator
            </Button>
          </HStack>
          <EvaluatorChoices query={query} search={search} onPick={pick} />
        </>
      )}
      {error && (
        <Text textStyle="sm" color="fg.error" role="alert" data-testid="saved-evaluator-error">
          {error}
        </Text>
      )}
    </VStack>
  );
}
