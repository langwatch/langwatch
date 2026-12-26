/**
 * One LangWatchQL statement edited in tabs: panes that draw it in words, and the Query pane that
 * edits its text. The caller owns the statement and its parse; this draws where the parse stands.
 */
import { Alert, Box, HStack, Spinner, Text, VStack } from "@chakra-ui/react";
import { TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "./button.tsx";
import { CodeTextarea, type CodeLineTone } from "./code-textarea.tsx";
import { SegmentedControl } from "./segmented-control.tsx";

/** A reason the parse refused the statement, at a place in it when it names one. */
export type StatementIssue = {
  code: string;
  message: string;
  at?: { line: number; column: number } | undefined;
};

/** Where the statement stands: written, being parsed, parsed, refused, or not answered. */
export type StatementCheck =
  | { status: "empty" }
  | { status: "checking" }
  | { status: "valid" }
  | { status: "invalid"; issues: readonly StatementIssue[] }
  | { status: "failed" };

export type StatementLineTone = (line: string, index: number) => CodeLineTone | undefined;

/** What a host's own input for the statement receives, in place of the built-in code box. */
export type StatementQueryInput = {
  statement: string;
  onChange: (statement: string) => void;
  issues: readonly StatementIssue[];
  invalid: boolean;
  "aria-label": string;
  "aria-describedby": string | undefined;
  minLines: number;
  testId: string;
};

export type StatementQueryInputRender = (input: StatementQueryInput) => ReactNode;

export type StatementQueryEditorProps = {
  statement: string;
  issues: readonly StatementIssue[];
  onChange: (statement: string) => void;
  /** Tints whole lines, e.g. what the statement selects and what it filters on. */
  lineTone?: StatementLineTone;
  "aria-label"?: string;
  minLines?: number;
  testId?: string;
  /** Draws the host's own input, e.g. one that completes from a schema; absent, the code box. */
  renderInput?: StatementQueryInputRender;
};

/** The statement's text, and one alert per issue the last parse refused it with. */
export function StatementQueryEditor({
  statement,
  issues,
  onChange,
  lineTone,
  "aria-label": ariaLabel = "LangWatchQL query",
  minLines = 4,
  testId = "query-statement",
  renderInput,
}: StatementQueryEditorProps) {
  const idPrefix = useId();
  const issueIds = issues.map((_, index) => `${idPrefix}-issue-${index}`);
  const describedBy = issueIds.length > 0 ? issueIds.join(" ") : undefined;

  return (
    <VStack align="stretch" gap={2}>
      {renderInput ? (
        renderInput({
          statement,
          onChange,
          issues,
          invalid: issues.length > 0,
          "aria-label": ariaLabel,
          "aria-describedby": describedBy,
          minLines,
          testId,
        })
      ) : (
        <CodeTextarea
          language="sql"
          minLines={minLines}
          lineTone={lineTone}
          aria-label={ariaLabel}
          data-testid={testId}
          value={statement}
          onChange={onChange}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          invalid={issues.length > 0}
          aria-describedby={describedBy}
        />
      )}
      {issues.map((issue, index) => (
        <Alert.Root
          key={`${issue.code}:${index}`}
          id={issueIds[index]}
          status="error"
          size="sm"
          data-testid="query-issue"
        >
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>
              {issue.at
                ? `Line ${issue.at.line}, column ${issue.at.column}`
                : "This query cannot be saved"}
            </Alert.Title>
            <Alert.Description>{issue.message}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      ))}
    </VStack>
  );
}

function OpenQueryButton({ onOpenQuery }: { onOpenQuery: () => void }) {
  return (
    <Button size="xs" variant="outline" onClick={onOpenQuery}>
      Open Query
    </Button>
  );
}

type WordsNoticeProps = {
  check: StatementCheck;
  isEditableInWords: boolean;
  isBeyondWords: boolean;
  onOpenQuery: () => void;
};

/** Why the words cannot be edited right now, or why what they say is refused, with the way out. */
function WordsNotice({ check, isEditableInWords, isBeyondWords, onOpenQuery }: WordsNoticeProps) {
  if (isEditableInWords) {
    if (check.status !== "invalid") return null;
    return (
      <Alert.Root status="error" size="sm" data-testid="what-words-issue">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>This query cannot be saved.</Alert.Title>
          <Alert.Description>{check.issues[0]?.message}</Alert.Description>
        </Alert.Content>
        <OpenQueryButton onOpenQuery={onOpenQuery} />
      </Alert.Root>
    );
  }
  if (isBeyondWords) {
    return (
      <Alert.Root status="info" size="sm" data-testid="what-words-beyond">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>The query says more than these words can show.</Alert.Title>
          <Alert.Description>
            It has a part such as GROUP BY, ORDER BY or a comment. Edit it in Query.
          </Alert.Description>
        </Alert.Content>
        <OpenQueryButton onOpenQuery={onOpenQuery} />
      </Alert.Root>
    );
  }
  if (check.status === "checking") {
    return (
      <HStack gap={2} color="fg.muted" data-testid="what-checking">
        <Spinner size="xs" />
        <Text textStyle="xs">Checking the query</Text>
      </HStack>
    );
  }
  return null;
}

/** Where the statement's first issue sits, in words: "on line 3", or nothing when it names none. */
function issuePlaceOf(check: StatementCheck): string {
  const at = check.status === "invalid" ? check.issues[0]?.at : undefined;
  return at ? ` on line ${at.line}` : "";
}

/**
 * Under words that cannot be edited because the query does not parse: one small line saying where
 * the issue is, that Query shows it, and that the words above are the last version that worked.
 */
function StaleWordsNotice({
  check,
  onOpenQuery,
}: {
  check: StatementCheck;
  onOpenQuery: () => void;
}) {
  const words =
    check.status === "empty"
      ? "The query is empty. Write one in Query to edit these words."
      : `The query has an issue${issuePlaceOf(check)}. Query shows it; until it is fixed, these words show the last version that worked.`;
  return (
    <HStack gap={1.5} align="center" color="fg.muted" data-testid="what-words-stale">
      <Box color="fg.warning" flexShrink={0} display="inline-flex">
        <TriangleAlert size={12} aria-hidden />
      </Box>
      <Text textStyle="xs">{words}</Text>
      <Button size="xs" variant="ghost" flexShrink={0} onClick={onOpenQuery}>
        Open Query
      </Button>
    </HStack>
  );
}

/** Whether the words are a stale copy of the last statement that parsed. */
function isStale({
  check,
  isEditableInWords,
  isBeyondWords,
}: {
  check: StatementCheck;
  isEditableInWords: boolean;
  isBeyondWords: boolean;
}): boolean {
  if (isEditableInWords || isBeyondWords) return false;
  return check.status === "empty" || check.status === "invalid" || check.status === "valid";
}

export type StatementEditorTab = { value: string; label: string };

export type StatementEditorTabsProps = {
  /** Must include "query"; the first is the tab shown first. */
  tabs: readonly StatementEditorTab[];
  /** The pane of every tab except "query". */
  panes: Readonly<Record<string, ReactNode>>;
  query: {
    statement: string;
    onChange: (statement: string) => void;
    lineTone?: StatementLineTone;
    renderInput?: StatementQueryInputRender;
    /** Shown under Query while the statement is empty. */
    emptyHint?: ReactNode;
  };
  check: StatementCheck;
  /** Whether the words print back this whole statement, so an edit in words keeps all of it. */
  isEditableInWords: boolean;
  /** Whether the words are this statement's but hold less than it says. */
  isBeyondWords: boolean;
  onRetry: () => void;
  /** Shown above every pane. */
  notices?: ReactNode;
  /** Places the tab switch and the body, e.g. the switch in a section header. */
  renderFrame?: (parts: { tabs: ReactNode; body: ReactNode }) => ReactNode;
  tab?: string;
  onTabChange?: (tab: string) => void;
};

function defaultFrame({ tabs, body }: { tabs: ReactNode; body: ReactNode }) {
  return (
    <VStack align="stretch" gap={3}>
      <HStack justify="flex-end">{tabs}</HStack>
      {body}
    </VStack>
  );
}

export function StatementEditorTabs({
  tabs,
  panes,
  query,
  check,
  isEditableInWords,
  isBeyondWords,
  onRetry,
  notices,
  renderFrame = defaultFrame,
  tab: controlledTab,
  onTabChange,
}: StatementEditorTabsProps) {
  const [ownTab, setOwnTab] = useState(tabs[0]?.value ?? "query");
  const tab = controlledTab ?? ownTab;
  const selectTab = (next: string) => {
    setOwnTab(next);
    onTabChange?.(next);
  };
  const issues = check.status === "invalid" ? check.issues : [];

  const switcher = (
    <SegmentedControl
      size="xs"
      aria-label="View"
      items={tabs.map(({ value, label }) => ({ value, label }))}
      value={tab}
      onValueChange={({ value }) => selectTab(value ?? tabs[0]?.value ?? "query")}
    />
  );

  const body = (
    <VStack align="stretch" gap={3}>
      {check.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="what-check-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Couldn't check the query.</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </Alert.Root>
      )}
      {notices}
      {tab === "query" ? (
        <VStack align="stretch" gap={2}>
          <StatementQueryEditor
            statement={query.statement}
            issues={issues}
            onChange={query.onChange}
            lineTone={query.lineTone}
            renderInput={query.renderInput}
          />
          {check.status === "empty" && query.emptyHint !== undefined && (
            <Text textStyle="xs" color="fg.muted" data-testid="what-empty">
              {query.emptyHint}
            </Text>
          )}
        </VStack>
      ) : (
        <VStack align="stretch" gap={3}>
          <WordsNotice
            check={check}
            isEditableInWords={isEditableInWords}
            isBeyondWords={isBeyondWords}
            onOpenQuery={() => selectTab("query")}
          />
          {panes[tab]}
          {isStale({ check, isEditableInWords, isBeyondWords }) && (
            <StaleWordsNotice check={check} onOpenQuery={() => selectTab("query")} />
          )}
        </VStack>
      )}
    </VStack>
  );

  return <>{renderFrame({ tabs: switcher, body })}</>;
}
