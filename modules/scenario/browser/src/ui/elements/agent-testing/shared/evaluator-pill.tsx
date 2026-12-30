/**
 * One evaluator's reading, as a pill: name, then verdict. Pass/fail reads
 * Pass or Fail with a colored dot; a score reads its number with no dot.
 * An evaluator with nothing to read is muted and says so.
 * @see specs/features/agent-testing/results-tabs.feature
 */

import { formatScore } from "@langwatch/design-system/metric-value-formatters";
import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";

import type {
  EvaluatorSummary,
  RunEvaluation,
} from "../../../../model/agent-testing/results/evaluation-summaries.ts";
import { SCENARIO_RUN_STATUS_CONFIG } from "../../../../model/scenario-run-status-config.ts";
import { formatPassRate, PASS_RATE_AMBER_COLOR, passRateColor } from "./pass-rate-color";

/**
 * What a pill reads: one verdict, a rate over many, a number, or nothing.
 * Over many scenarios, `errored` counts the evaluations that failed with an error.
 */
export type EvaluatorPillReading =
  | { kind: "verdict"; passed: boolean }
  | { kind: "rate"; passRate: number; errored?: number }
  | { kind: "score"; score: number; errored?: number }
  | { kind: "label"; label: string; errored?: number }
  | { kind: "skipped" }
  | { kind: "error"; errored?: number };

/** The reading of one result on one scenario run: a number, else its label, else skipped. */
export function readingOfEvaluation(evaluation: RunEvaluation): EvaluatorPillReading {
  switch (evaluation.status) {
    case "passed":
      return { kind: "verdict", passed: true };
    case "failed":
      return { kind: "verdict", passed: false };
    case "scored":
      if (evaluation.score !== undefined) return { kind: "score", score: evaluation.score };
      return evaluation.label ? { kind: "label", label: evaluation.label } : { kind: "skipped" };
    case "error":
      return { kind: "error" };
    case "skipped":
      return { kind: "skipped" };
  }
}

/** The reading of one evaluator over every scenario run of a run. */
export function readingOfSummary(summary: EvaluatorSummary): EvaluatorPillReading {
  const errored = summary.errored;
  if (summary.kind === "passfail" && summary.passRate !== null) {
    return { kind: "rate", passRate: summary.passRate, errored };
  }
  if (summary.kind === "score" && summary.meanScore !== null) {
    return { kind: "score", score: summary.meanScore, errored };
  }
  const [label, ...others] = summary.labels;
  if (label !== undefined) {
    const shown = others.length > 0 ? `${others.length + 1} labels` : label;
    return { kind: "label", label: shown, errored };
  }
  if (errored > 0) {
    return { kind: "error", errored };
  }
  return { kind: "skipped" };
}

/** "1 error" or "3 errors". */
function errorCountText(errored: number): string {
  return `${errored} ${errored === 1 ? "error" : "errors"}`;
}

/** The error count a reading over many scenarios carries, or 0. */
function erroredOf(reading: EvaluatorPillReading): number {
  return "errored" in reading ? (reading.errored ?? 0) : 0;
}

const PASSED_COLOR = SCENARIO_RUN_STATUS_CONFIG[ScenarioRunStatus.SUCCESS].fgColor;
const FAILED_COLOR = SCENARIO_RUN_STATUS_CONFIG[ScenarioRunStatus.FAILED].fgColor;

/**
 * How big the pill is drawn. "md" matches the 32px pass block of a header
 * line, so the two read as peers; "sm" fits a table cell.
 */
const PILL_SIZES = {
  sm: {
    height: undefined,
    paddingX: 2,
    paddingY: 0.5,
    textStyle: "micro",
    dot: "6px",
  },
  md: {
    height: "32px",
    paddingX: 2.5,
    paddingY: 0,
    textStyle: "caption",
    dot: "8px",
  },
} as const;

/** The word or the number a reading shows, and the colour of its dot. */
function readingText(reading: EvaluatorPillReading): {
  text: string;
  dotColor: string | null;
  muted: boolean;
} {
  switch (reading.kind) {
    case "verdict":
      return {
        text: reading.passed ? "Pass" : "Fail",
        dotColor: reading.passed ? PASSED_COLOR : FAILED_COLOR,
        muted: false,
      };
    case "rate":
      return {
        text: formatPassRate(reading.passRate),
        dotColor: passRateColor(reading.passRate),
        muted: false,
      };
    case "score":
      return { text: formatScore(reading.score), dotColor: null, muted: false };
    case "label":
      return { text: reading.label, dotColor: null, muted: false };
    case "error":
      return {
        text: reading.errored ? errorCountText(reading.errored) : "Error",
        dotColor: PASS_RATE_AMBER_COLOR,
        muted: false,
      };
    case "skipped":
      return { text: "Skipped", dotColor: null, muted: true };
  }
}

/** What the hover says about a reading. */
function pillTitle({ name, reading }: { name: string; reading: EvaluatorPillReading }): string {
  const errored = erroredOf(reading);
  const failedWithError = `${errored} ${errored === 1 ? "evaluation" : "evaluations"} failed with an error`;
  const errorNote = errored > 0 ? `, ${failedWithError}` : "";
  switch (reading.kind) {
    case "skipped":
      return `${name}: nothing to read on this scenario`;
    case "error":
      return errored > 0 ? `${name}: ${failedWithError}` : `${name}: the evaluator could not run`;
    case "rate":
      return `${name}: pass rate over the run${errorNote}`;
    case "score":
      return `${name}: score${errorNote}`;
    case "label":
      return `${name}: ${reading.label}${errorNote}`;
    case "verdict":
      return name;
  }
}

export type EvaluatorPillProps = {
  evaluatorId: string;
  name: string;
  reading: EvaluatorPillReading;
  size?: keyof typeof PILL_SIZES;
};

export function EvaluatorPill({ evaluatorId, name, reading, size = "sm" }: EvaluatorPillProps) {
  const sizes = PILL_SIZES[size];
  const { text, dotColor, muted } = readingText(reading);
  const title = pillTitle({ name, reading });
  const errored = reading.kind === "error" ? 0 : erroredOf(reading);

  return (
    <HStack
      gap={size === "md" ? 2 : 1.5}
      height={sizes.height}
      paddingX={sizes.paddingX}
      paddingY={sizes.paddingY}
      borderWidth="1px"
      borderColor="border"
      borderRadius="lg"
      background="bg"
      whiteSpace="nowrap"
      opacity={muted ? 0.7 : 1}
      title={title}
      data-testid={`evaluator-pill-${evaluatorId}`}
      data-reading={reading.kind}
    >
      <Text
        as="span"
        textStyle={sizes.textStyle}
        fontWeight="medium"
        color="fg.muted"
        truncate
        maxWidth="180px"
      >
        {name}
      </Text>
      <HStack gap={1} flexShrink={0}>
        {dotColor ? (
          <Box
            width={sizes.dot}
            height={sizes.dot}
            borderRadius="full"
            backgroundColor={dotColor}
            flexShrink={0}
            data-testid="evaluator-pill-dot"
          />
        ) : null}
        <Text
          as="span"
          textStyle={sizes.textStyle}
          fontWeight="semibold"
          fontVariantNumeric="tabular-nums"
          color={muted ? "fg.muted" : "fg"}
        >
          {text}
        </Text>
      </HStack>
      {errored > 0 ? (
        <HStack gap={1} flexShrink={0} data-testid="evaluator-pill-errors">
          <Box
            width={sizes.dot}
            height={sizes.dot}
            borderRadius="full"
            backgroundColor={PASS_RATE_AMBER_COLOR}
            flexShrink={0}
          />
          <Text as="span" textStyle={sizes.textStyle} fontWeight="medium" color="fg.muted">
            {errorCountText(errored)}
          </Text>
        </HStack>
      ) : null}
    </HStack>
  );
}

/** The row a suite editor or a run dialog lays its evaluator pills in. */
export function EvaluatorPillRow({ children }: { children: React.ReactNode }) {
  return (
    <HStack gap={1.5} flexWrap="wrap" alignItems="center">
      {children}
    </HStack>
  );
}
