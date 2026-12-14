/**
 * The editor's "What to evaluate" section: Plain words, Variables and Query over one statement.
 * The tab is local view state; the statement and its parse come from useWhatToEvaluate.
 */
import {
  Alert,
  Button,
  Code,
  HStack,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { MonitorQueryIssue } from "@langwatch/monitor-contract";
import { useState } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { SentenceReading } from "../../model/online-evaluation-judge.ts";
import { upstreamIdsOf } from "../../model/online-evaluation-query-words.ts";
import { PlainWordsSentence } from "../blocks/plain-words-sentence.tsx";
import { QueryStatementEditor } from "../blocks/query-statement-editor.tsx";
import { QueryVariablesRows } from "../blocks/query-variables-rows.tsx";
import { EditorSection } from "../elements/editor-section.tsx";

type WhatTab = "plain" | "variables" | "query";

const TABS = [
  { value: "plain", label: "Plain words" },
  { value: "variables", label: "Variables" },
  { value: "query", label: "Query" },
];

/** A statement written in words that the parse refused: still editable here, the issue named. */
function WordsIssue({
  issues,
  onOpenQuery,
}: {
  issues: readonly MonitorQueryIssue[];
  onOpenQuery: () => void;
}) {
  return (
    <Alert.Root status="error" size="sm" data-testid="what-words-issue">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>This query cannot be saved.</Alert.Title>
        <Alert.Description>{issues[0]?.message}</Alert.Description>
      </Alert.Content>
      <Button size="xs" variant="outline" onClick={onOpenQuery}>
        Open Query
      </Button>
    </Alert.Root>
  );
}

/** Why the words cannot be edited right now, or why what they say is refused, with the way out. */
function WordsNotice({ what, onOpenQuery }: { what: WhatToEvaluate; onOpenQuery: () => void }) {
  if (what.isEditableInWords) {
    return what.check.status === "invalid" ? (
      <WordsIssue issues={what.check.issues} onOpenQuery={onOpenQuery} />
    ) : null;
  }
  if (what.isBeyondWords) {
    return (
      <Alert.Root status="info" size="sm" data-testid="what-words-beyond">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>The query says more than these words can show.</Alert.Title>
          <Alert.Description>
            It has a part such as GROUP BY, ORDER BY or a comment. Edit it in Query.
          </Alert.Description>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={onOpenQuery}>
          Open Query
        </Button>
      </Alert.Root>
    );
  }
  if (what.check.status === "checking") {
    return (
      <HStack gap={2} color="fg.muted" data-testid="what-checking">
        <Spinner size="xs" />
        <Text textStyle="xs">Checking the query</Text>
      </HStack>
    );
  }
  const title =
    what.check.status === "empty"
      ? "The query is empty."
      : "The query has an issue, so this shows the last version that parsed.";
  return (
    <Alert.Root status="warning" size="sm" data-testid="what-words-stale">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{title}</Alert.Title>
        <Alert.Description>Fix the query to edit here.</Alert.Description>
      </Alert.Content>
      <Button size="xs" variant="outline" onClick={onOpenQuery}>
        Open Query
      </Button>
    </Alert.Root>
  );
}

/** When a query that needs ClickHouse is judged: a minute after the trace, or not yet. */
function MicrobatchNotice({ isOn }: { isOn: boolean }) {
  if (isOn) {
    return (
      <Alert.Root status="info" size="sm" data-testid="what-microbatch">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Checked once a minute</Alert.Title>
          <Alert.Description>
            This query reads more than one trace can answer, so traces are checked once a minute.
            Results come about a minute after a trace settles.
          </Alert.Description>
        </Alert.Content>
      </Alert.Root>
    );
  }
  return (
    <Alert.Root status="warning" size="sm" data-testid="what-microbatch-off">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>This query is not judged yet</Alert.Title>
        <Alert.Description>
          It reads more than one trace can answer, which this project does not run yet. Use
          conditions on metadata, model, trace name, cost, duration or span name to judge traces as
          they arrive.
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

/** "A", "A and B", "A, B and C". */
function listed(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** A query that reads another evaluation's result runs when that result lands (ADR-249). */
function UpstreamNotice({ upstreamIds }: { upstreamIds: readonly string[] }) {
  const { nameOf } = useUpstreamEvaluations();
  const names = listed(upstreamIds.map((id) => nameOf(id) ?? id));
  return (
    <Alert.Root status="info" size="sm" data-testid="what-upstream">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Runs when {names} lands on a trace</Alert.Title>
        <Alert.Description>
          Each trace is checked about a minute after that result arrives. The judge can also read
          its answer as <Code fontSize="xs">{"{{upstream_result}}"}</Code> and its details as{" "}
          <Code fontSize="xs">{"{{upstream_details}}"}</Code>.
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

export function WhatToEvaluateSection({
  what,
  isActive,
  onActivate,
  reading,
}: {
  what: WhatToEvaluate;
  isActive: boolean;
  onActivate: () => void;
  /** How the plain-words sentence ends for the engine picked. */
  reading?: SentenceReading;
}) {
  const [tab, setTab] = useState<WhatTab>("plain");
  const [isQueryShown, setIsQueryShown] = useState(false);
  const isMicrobatchOn = useMonitorHost().isMicrobatchEnabled() === true;
  const issues = what.check.status === "invalid" ? what.check.issues : [];
  const upstreamIds = upstreamIdsOf(what.parts);
  const isUpstream = isMicrobatchOn && upstreamIds.length > 0;

  return (
    <EditorSection
      number={1}
      title="What to evaluate"
      isActive={isActive}
      onActivate={onActivate}
      testId="what-to-evaluate"
      actions={
        <SegmentedControl
          size="xs"
          aria-label="View"
          items={TABS}
          value={tab}
          onValueChange={({ value }) => setTab((value ?? "plain") as WhatTab)}
        />
      }
    >
      <VStack align="stretch" gap={3}>
        {what.check.status === "failed" && (
          <Alert.Root status="error" size="sm" data-testid="what-check-failed">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>Couldn't check the query.</Alert.Title>
            </Alert.Content>
            <Button size="xs" variant="outline" onClick={what.retry}>
              Retry
            </Button>
          </Alert.Root>
        )}

        {isUpstream && <UpstreamNotice upstreamIds={upstreamIds} />}
        {what.isMicrobatch && what.isConfirmed && !isUpstream && (
          <MicrobatchNotice isOn={isMicrobatchOn} />
        )}
        {tab === "plain" && (
          <VStack align="stretch" gap={3}>
            <WordsNotice what={what} onOpenQuery={() => setTab("query")} />
            <PlainWordsSentence
              parts={what.parts}
              isEditable={what.isEditableInWords}
              onChange={what.editParts}
              reading={reading}
            />
          </VStack>
        )}
        {tab === "variables" && (
          <VStack align="stretch" gap={3}>
            <WordsNotice what={what} onOpenQuery={() => setTab("query")} />
            <QueryVariablesRows
              parts={what.parts}
              isEditable={what.isEditableInWords}
              onChange={what.editParts}
              isQueryShown={isQueryShown}
              onQueryShownChange={setIsQueryShown}
            />
            {isQueryShown && (
              <QueryStatementEditor
                statement={what.statement}
                issues={issues}
                onChange={what.writeStatement}
              />
            )}
          </VStack>
        )}
        {tab === "query" && (
          <VStack align="stretch" gap={2}>
            <QueryStatementEditor
              statement={what.statement}
              issues={issues}
              onChange={what.writeStatement}
            />
            {what.check.status === "empty" && (
              <Text textStyle="xs" color="fg.muted" data-testid="what-empty">
                Write a statement over traces, such as SELECT TraceId FROM traces.
              </Text>
            )}
          </VStack>
        )}
      </VStack>
    </EditorSection>
  );
}
