/**
 * The Query view: the LangWatchQL statement itself (WHERE holds the filters, SELECT the
 * variables), and the issues the last parse refused it with.
 */
import { CodeTextarea, type CodeLineTone } from "@langwatch/design-system/code-textarea";
import { Alert, VStack } from "@langwatch/design-system/primitives";
import type { MonitorQueryIssue } from "@langwatch/monitor-contract";
import { useId } from "react";

import { queryLineRoles, type QueryLineRole } from "../../model/online-evaluation-query-roles.ts";

/** What the judge reads (the selections) is orange, the filters (WHERE) blue. */
const ROLE_TONE: Record<QueryLineRole, CodeLineTone> = { selection: "orange", filter: "blue" };

export function QueryStatementEditor({
  statement,
  issues,
  onChange,
}: {
  statement: string;
  issues: readonly MonitorQueryIssue[];
  onChange: (statement: string) => void;
}) {
  const tones = queryLineRoles(statement).map((role) => (role ? ROLE_TONE[role] : undefined));
  const idPrefix = useId();
  const issueIds = issues.map((_, index) => `${idPrefix}-issue-${index}`);

  return (
    <VStack align="stretch" gap={2}>
      <CodeTextarea
        language="sql"
        minLines={4}
        lineTone={(_, index) => tones[index]}
        aria-label="LangWatchQL query"
        data-testid="query-statement"
        value={statement}
        onChange={onChange}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        invalid={issues.length > 0}
        aria-describedby={issueIds.length > 0 ? issueIds.join(" ") : undefined}
      />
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
