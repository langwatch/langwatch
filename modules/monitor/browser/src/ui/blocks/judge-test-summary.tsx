import { Badge, HStack, Text } from "@langwatch/design-system/primitives";

import type { JudgeTestTotals } from "../../behavior/use-judge-test.ts";
import {
  agreementWordsOf,
  type JudgeTestAnswer,
  tallyOf,
  type TallyChip,
} from "../../model/judge-test-rows.ts";
import type { VerdictReading } from "../../model/judge-verdict.ts";
import { costWordsOf } from "../../model/online-evaluation-results-words.ts";

const CHIP_PALETTE: Readonly<Record<TallyChip["tone"], string>> = {
  good: "green",
  bad: "red",
  neutral: "gray",
  marked: "orange",
};

/** What a finished run cost and took: "$0.0009 · 3.5 s". */
function totalsWordsOf({
  totals,
  canViewCost,
}: {
  totals: JudgeTestTotals;
  canViewCost: boolean;
}): string {
  const { costUsd } = totals;
  // Nothing to pay says nothing; a judge whose price is not known says so.
  const cost = costUsd ? costWordsOf({ costUsd, canViewCost: true }).text : "";
  const known = cost !== "" && totals.hasLateCosts ? `at least ${cost}` : cost;
  const words = canViewCost && costUsd === null ? "cost not known" : known;
  return [words, `${totals.seconds.toFixed(1)} s`].filter((part) => part !== "").join(" · ");
}

/** The line over the table: what a run would cost, then how its answers fell. */
export function JudgeTestSummary({
  answers,
  reading,
  totals,
  planWords,
  canViewCost,
}: {
  /** The answers that still stand. */
  answers: readonly JudgeTestAnswer[];
  reading: VerdictReading;
  totals: JudgeTestTotals | undefined;
  /** Said before a run, such as "10 rows · about $0.02 to run". */
  planWords: string;
  canViewCost: boolean;
}) {
  const agreement = agreementWordsOf(answers);
  if (answers.length === 0) {
    return planWords === "" ? null : (
      <Text textStyle="xs" color="fg.muted" data-testid="judge-test-summary">
        {planWords}
      </Text>
    );
  }
  return (
    <HStack as="output" gap={1.5} flexWrap="wrap" data-testid="judge-test-summary">
      {agreement !== "" && (
        <Text textStyle="xs" fontWeight="medium" marginEnd={1}>
          {agreement}
        </Text>
      )}
      {tallyOf({ answers, reading }).map((chip) => (
        <Badge key={chip.key} size="sm" colorPalette={CHIP_PALETTE[chip.tone]}>
          {chip.label}
        </Badge>
      ))}
      {totals && (
        <Text textStyle="xs" color="fg.muted" marginInlineStart="auto">
          {totalsWordsOf({ totals, canViewCost })}
        </Text>
      )}
    </HStack>
  );
}
