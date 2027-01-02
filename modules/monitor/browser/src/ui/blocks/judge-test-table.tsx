/**
 * Test it's rows as a table: a column per variable the judge reads, the expected answer where
 * there is one, and the answer. Any cell is edited in place; a row opens from its number.
 */
import { ListTable } from "@langwatch/design-system/list-table";
import {
  Box,
  Button,
  HStack,
  IconButton,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import type { ShownAnswer } from "../../behavior/use-judge-test.ts";
import {
  answerViewOf,
  cellTextOf,
  cellWordsOf,
  type JudgeTestRow,
  valueOf,
} from "../../model/judge-test-rows.ts";
import type { VerdictReading } from "../../model/judge-verdict.ts";
import { AnswerBadge } from "../elements/answer-badge.tsx";
import { EditableCell } from "../elements/editable-cell.tsx";
import { VariableLabel } from "../elements/variable-label.tsx";

/** A row with its answer, if it was run, and whether it is being judged now. */
export type AnsweredRow = Readonly<{
  row: JudgeTestRow;
  answer: ShownAnswer | undefined;
  isRunning: boolean;
}>;

/** What a cell or the expected answer was changed to; no variable is the expected answer. */
type CellEdit = Readonly<{ rowId: string; variable?: string; text: string }>;

function RowNumber({
  number,
  row,
  onOpen,
  onRemove,
}: {
  number: number;
  row: JudgeTestRow;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <VStack gap={0}>
      <Button
        size="2xs"
        variant="ghost"
        color="fg.muted"
        fontWeight="normal"
        minWidth={6}
        paddingX={1}
        aria-label={`Open row ${number}`}
        onClick={onOpen}
        data-testid={`judge-test-open-${row.id}`}
      >
        {number}
      </Button>
      {row.isTyped && (
        <IconButton
          size="2xs"
          variant="ghost"
          color="fg.subtle"
          aria-label={`Remove row ${number}`}
          onClick={onRemove}
        >
          <X size={12} />
        </IconButton>
      )}
    </VStack>
  );
}

function Answer({
  answered: { answer, isRunning },
  reading,
}: {
  answered: AnsweredRow;
  reading: VerdictReading;
}) {
  if (isRunning) return <Spinner size="xs" color="fg.muted" aria-label="Running" />;
  if (!answer) {
    return (
      <Text color="fg.subtle" aria-label="Not run">
        –
      </Text>
    );
  }
  const view = answerViewOf({ answer, reading });
  return <AnswerBadge view={view} result={answer.result} isStale={answer.isStale} />;
}

/** Whether a row stands out: it is unlike the expected answer, or not what it was. */
function isMarked({ answer }: AnsweredRow, reading: VerdictReading): boolean {
  if (!answer || answer.isStale) return false;
  const view = answerViewOf({ answer, reading });
  return view.differs || view.was !== undefined;
}

export function JudgeTestTable({
  rows,
  variables,
  columnSource,
  expectedSource,
  hasExpected,
  reading,
  isLoading,
  onEdit,
  onOpen,
  onAdd,
  onRemove,
}: {
  rows: readonly AnsweredRow[];
  variables: readonly string[];
  /** What fills a variable's column, drawn under its name. */
  columnSource: (variable: string) => ReactNode;
  expectedSource?: ReactNode;
  hasExpected: boolean;
  reading: VerdictReading;
  isLoading: boolean;
  onEdit: (edit: CellEdit) => void;
  onOpen: (rowId: string) => void;
  /** Absent where every row is made elsewhere. */
  onAdd?: (() => void) | undefined;
  onRemove?: ((rowId: string) => void) | undefined;
}) {
  return (
    <VStack align="stretch" gap={1.5}>
      <Box bg="bg.panel" borderRadius="lg">
        <ListTable
          density="compact"
          columnRules
          headerLayout="content"
          headerCase="sentence"
          tableLayout="fixed"
          scroll="x"
          scrollLabel="Rows"
          minWidth={`${variables.length * 118 + (hasExpected ? 212 : 120)}px`}
          loading={isLoading}
          aria-label="Rows"
          data-testid="judge-test-rows"
        >
          <ListTable.Header>
            <ListTable.Row>
              <ListTable.ColumnHeader width="40px" label="Row" />
              {variables.map((variable) => (
                <ListTable.ColumnHeader key={variable}>
                  <VStack align="start" gap={1} minWidth={0}>
                    <VariableLabel name={variable} />
                    {columnSource(variable)}
                  </VStack>
                </ListTable.ColumnHeader>
              ))}
              {hasExpected && (
                <ListTable.ColumnHeader width="92px">
                  <VStack align="start" gap={1} minWidth={0}>
                    <Text textStyle="xs">Expected</Text>
                    {expectedSource}
                  </VStack>
                </ListTable.ColumnHeader>
              )}
              <ListTable.ColumnHeader width="80px">
                <Text textStyle="xs">Answer</Text>
              </ListTable.ColumnHeader>
            </ListTable.Row>
          </ListTable.Header>
          <ListTable.Body>
            {rows.map((answered, index) => {
              const { row } = answered;
              return (
                <ListTable.Row
                  key={row.id}
                  {...(isMarked(answered, reading) ? { tone: "warning" as const } : {})}
                  data-testid={`judge-test-row-${row.id}`}
                >
                  <ListTable.Cell valign="top" align="center">
                    <RowNumber
                      number={index + 1}
                      row={row}
                      onOpen={() => onOpen(row.id)}
                      onRemove={() => onRemove?.(row.id)}
                    />
                  </ListTable.Cell>
                  {variables.map((variable) => {
                    const value = valueOf({ row, variable });
                    return (
                      <ListTable.Cell key={variable} valign="top">
                        <EditableCell
                          label={`${variable}, row ${index + 1}`}
                          shown={cellWordsOf(value)}
                          text={cellTextOf(value)}
                          onChange={(text) => onEdit({ rowId: row.id, variable, text })}
                          testId={`judge-test-cell-${row.id}-${variable}`}
                        />
                      </ListTable.Cell>
                    );
                  })}
                  {hasExpected && (
                    <ListTable.Cell valign="top">
                      <EditableCell
                        label={`Expected answer, row ${index + 1}`}
                        shown={row.expected}
                        text={row.expected}
                        onChange={(text) => onEdit({ rowId: row.id, text })}
                        testId={`judge-test-expected-${row.id}`}
                      />
                    </ListTable.Cell>
                  )}
                  <ListTable.Cell valign="top">
                    <Answer answered={answered} reading={reading} />
                  </ListTable.Cell>
                </ListTable.Row>
              );
            })}
          </ListTable.Body>
        </ListTable>
      </Box>
      {onAdd && (
        <HStack>
          <Button size="xs" variant="ghost" color="fg.muted" onClick={onAdd}>
            <Plus size={12} /> Add row
          </Button>
        </HStack>
      )}
    </VStack>
  );
}
