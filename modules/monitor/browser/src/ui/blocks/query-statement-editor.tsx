/**
 * The Query view: the LangWatchQL statement itself (WHERE holds the filters, SELECT the
 * variables), and the issues the last parse refused it with.
 */
import { Alert, Textarea, VStack } from "@langwatch/design-system/primitives";
import type { MonitorQueryIssue } from "@langwatch/monitor-contract";
import { useId } from "react";

export function QueryStatementEditor({
  statement,
  issues,
  onChange,
}: {
  statement: string;
  issues: readonly MonitorQueryIssue[];
  onChange: (statement: string) => void;
}) {
  const lines = Math.max(4, statement.split("\n").length + 1);
  const idPrefix = useId();
  const issueIds = issues.map((_, index) => `${idPrefix}-issue-${index}`);

  return (
    <VStack align="stretch" gap={2}>
      <Textarea
        aria-label="LangWatchQL query"
        data-testid="query-statement"
        value={statement}
        onChange={(event) => onChange(event.target.value)}
        fontFamily="mono"
        textStyle="sm"
        rows={lines}
        resize="vertical"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        bg="bg.subtle"
        aria-invalid={issues.length > 0}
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
