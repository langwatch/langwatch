/** One row of Test it in full: its answer and why, then each variable as the judge read it. */
import {
  Box,
  Button,
  Heading,
  HStack,
  IconButton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronLeft, ChevronRight, ExternalLink, Play, Plus, X } from "lucide-react";

import { answerViewOf, isEmptyRow, valueOf } from "../../model/judge-test-rows.ts";
import type { VerdictReading } from "../../model/judge-verdict.ts";
import { AnswerBadge } from "../elements/answer-badge.tsx";
import { ReadableValue } from "../elements/readable-value.tsx";
import { VariableLabel } from "../elements/variable-label.tsx";
import type { AnsweredRow } from "./judge-test-table.tsx";
import { JudgedResult } from "./judged-result.tsx";

function Verdict({ answered, reading }: { answered: AnsweredRow; reading: VerdictReading }) {
  const { answer, row } = answered;
  if (!answer) return null;
  const view = answerViewOf({ answer, reading });
  return (
    <JudgedResult
      run={answer.result}
      badge={<AnswerBadge view={view} result={answer.result} isStale={answer.isStale} />}
      end={
        row.expected.trim() !== "" && (
          <Text textStyle="xs" color={view.differs ? "orange.fg" : "fg.muted"}>
            Expected {row.expected}
          </Text>
        )
      }
      testId="judge-test-verdict"
    />
  );
}

export function JudgeTestRowDetails({
  answered,
  position,
  total,
  variables,
  reading,
  runBlocked,
  onStep,
  onClose,
  onRun,
  onOpenTrace,
  onAddToDataset,
}: {
  answered: AnsweredRow;
  /** The row's place in the table, from 1. */
  position: number;
  total: number;
  variables: readonly string[];
  reading: VerdictReading;
  runBlocked: boolean;
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
  onRun: () => void;
  /** Absent for a row that was read from no trace. */
  onOpenTrace?: (() => void) | undefined;
  /** Absent for a member who may not add to a dataset. */
  onAddToDataset?: (() => void) | undefined;
}) {
  const { row, isRunning } = answered;
  return (
    <VStack align="stretch" gap={3} data-testid="judge-test-row-details">
      <HStack gap={1} minHeight="32px">
        <Heading as="h2" textStyle="sm" fontWeight="semibold">
          Row {position}
        </Heading>
        <Text textStyle="sm" color="fg.muted" flex={1}>
          of {total}
        </Text>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="Previous row"
          disabled={position <= 1}
          onClick={() => onStep(-1)}
        >
          <ChevronLeft size={14} />
        </IconButton>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="Next row"
          disabled={position >= total}
          onClick={() => onStep(1)}
        >
          <ChevronRight size={14} />
        </IconButton>
        <IconButton size="xs" variant="ghost" aria-label="Back to the rows" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </HStack>
      <Verdict answered={answered} reading={reading} />
      <Text textStyle="xs" fontWeight="semibold">
        Data sent
      </Text>
      {variables.map((variable) => (
        <VStack key={variable} align="stretch" gap={1.5}>
          <Box>
            <VariableLabel name={variable} />
          </Box>
          <Box
            borderWidth="1px"
            borderColor="border.muted"
            borderRadius="md"
            bg="bg.panel"
            paddingX={3}
            paddingY={2}
          >
            <ReadableValue value={valueOf({ row, variable })} />
          </Box>
        </VStack>
      ))}
      <HStack gap={2}>
        {onAddToDataset && (
          <Button
            size="xs"
            variant="outline"
            bg="bg.panel"
            onClick={onAddToDataset}
            disabled={isEmptyRow({ row, variables })}
          >
            <Plus size={12} /> Add to dataset
          </Button>
        )}
        {onOpenTrace && (
          <Button size="xs" variant="ghost" onClick={onOpenTrace}>
            <ExternalLink size={12} />
            {row.conversationId === undefined ? "Open trace" : "Open conversation"}
          </Button>
        )}
        <Spacer />
        <Button
          size="xs"
          variant="outline"
          bg="bg.panel"
          onClick={onRun}
          loading={isRunning}
          disabled={runBlocked}
        >
          <Play size={12} /> Run this row
        </Button>
      </HStack>
    </VStack>
  );
}
