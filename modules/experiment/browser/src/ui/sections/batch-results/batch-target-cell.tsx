/**
 * BatchTargetCell - Displays a target's output and evaluator results in the batch
 * results table
 */

import { formatCost } from "@langwatch/design-system/metric-value-formatters";
import {
  Alert,
  Box,
  Button,
  HStack,
  Portal,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { isTextLikelyOverflowing } from "@langwatch/design-system/text-overflow";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { LuCheck, LuCopy, LuListTree } from "react-icons/lu";

import { useHoverReveal } from "../../../behavior/batch-evaluation-results/use-hover-reveal.ts";
import { type RowCost, rowCostOf } from "../../../model/batch-evaluation-results.row-cost.ts";
import {
  COLLAPSED_CELL_HEIGHT_PX,
  collapsedPreviewOf,
  DEFAULT_ROW_HEIGHT,
  type RowHeight,
} from "../../../model/batch-evaluation-results.row-height.ts";
import { formatTargetOutput } from "../../../model/format-target-output.ts";
import { isRatableCell } from "../../../model/result-feedback.ts";
import { EvaluatorResultCell } from "../../elements/evaluator/evaluator-result-cell.tsx";
import { useEscapeHold } from "../../elements/result-feedback/use-escape-hold.ts";
import type { BatchEvaluatorResult, BatchTargetOutput } from "../batch-evaluation-results.types.ts";
import {
  type BatchCellFailure,
  type DescribeBatchCellFailure,
  expandedPositionOf,
  formatLatency,
  type RenderBatchEvaluatorResult,
  type RenderResultFeedback,
  type RenderTracePeek,
  useEscapeKey,
} from "./presentation.tsx";

// Max characters to display for performance
const MAX_DISPLAY_CHARS = 10000;

type BatchTargetCellProps = {
  /** Target output data for this row */
  targetOutput: BatchTargetOutput;
  isEvaluator?: boolean;
  // Evaluator ids to skip (comparison evaluators show in Winner column)
  suppressedEvaluatorIds?: Set<string>;
  /** Whether to render the target's output (default true) */
  showOutput?: boolean;
  /** Whether to render the evaluator score chips (default true) */
  showEvaluations?: boolean;
  /** Whether to render the cost/latency readout (default true) */
  showCostAndLatency?: boolean;
  /** How much of the collapsed output to show before it needs expanding */
  rowHeight?: RowHeight;
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  onOpenTrace?: (traceId: string) => void;
  /** The run row this cell sits in, which people's verdicts are keyed on. */
  rowIndex?: number;
  renderFeedback?: RenderResultFeedback;
};

/** A single cost/latency readout in the action bar — same tooltip + text shell either way. */
const MetricBadge = ({
  testId,
  tooltipLabel,
  children,
}: {
  testId: string;
  tooltipLabel: string;
  children: ReactNode;
}) => (
  <Tooltip content={tooltipLabel} positioning={{ placement: "top" }} openDelay={100}>
    <Text textStyle="micro" color="fg.muted" whiteSpace="nowrap" px={1} data-testid={testId}>
      {children}
    </Text>
  </Tooltip>
);

const cellFailureOf = ({
  targetOutput,
  describeFailure,
}: {
  targetOutput: BatchTargetOutput;
  describeFailure?: DescribeBatchCellFailure;
}): BatchCellFailure | null => {
  const described = describeFailure?.({
    error: targetOutput.error,
    domainError: targetOutput.domainError,
  });
  if (described) return described;
  const { error } = targetOutput;
  return error ? { title: error, description: "", raw: error } : null;
};

const useExpandedCell = ({ isEscapeHeld }: { isEscapeHeld: boolean }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const cellRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0 });
  const expand = useCallback(() => {
    if (cellRef.current) setPosition(expandedPositionOf(cellRef.current));
    setIsExpanded(true);
  }, []);
  const close = useCallback(() => setIsExpanded(false), []);
  useEscapeKey({ enabled: isExpanded && !isEscapeHeld, onEscape: close });
  return { cellRef, isExpanded, position, expand, close };
};

const useCopyText = (text: string) => {
  const [hasCopied, setHasCopied] = useState(false);
  const copy = useCallback(() => {
    if (!text) return;
    void navigator.clipboard.writeText(text);
    setHasCopied(true);
    setTimeout(() => setHasCopied(false), 2000);
  }, [text]);
  return { hasCopied, copy };
};

/**
 * The cell clamps to two lines, so the full error shows on hover (and on click through the
 * expanded overlay). The engine's own words ride along as detail: this is the on-request
 * surface. A describer with nothing better to say repeats the title as `raw`; show it once.
 */
const CellFailure = ({
  failure,
  expanded,
  targetId,
  onExpand,
}: {
  failure: BatchCellFailure;
  expanded: boolean;
  targetId: string;
  onExpand: () => void;
}) => {
  const errorBox = (
    <Alert.Root
      status="error"
      size="sm"
      cursor={expanded ? undefined : "pointer"}
      onClick={expanded ? undefined : onExpand}
      data-testid={`error-output-${targetId}`}
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title lineClamp={expanded ? undefined : 2}>{failure.title}</Alert.Title>
        {failure.description && (
          <Alert.Description lineClamp={expanded ? undefined : 2}>
            {failure.description}
          </Alert.Description>
        )}
      </Alert.Content>
    </Alert.Root>
  );
  if (expanded) return errorBox;

  return (
    <Tooltip
      content={
        <VStack align="start" gap={1} data-testid={`error-tooltip-${targetId}`}>
          <Text textStyle="bodySm" whiteSpace="pre-wrap" wordBreak="break-word">
            {failure.description ? `${failure.title}. ${failure.description}` : failure.title}
          </Text>
          {failure.raw && failure.raw !== failure.title && (
            <Text textStyle="caption" opacity={0.8} whiteSpace="pre-wrap" wordBreak="break-word">
              {failure.raw}
            </Text>
          )}
        </VStack>
      }
      positioning={{ placement: "top" }}
      openDelay={100}
      contentProps={{ maxWidth: "480px" }}
    >
      {errorBox}
    </Tooltip>
  );
};

export const OutputText = ({ text, isTruncated }: { text: string; isTruncated: boolean }) => (
  <Text textStyle="bodySm" whiteSpace="pre-wrap" wordBreak="break-word">
    {text}
    {isTruncated && (
      <Box as="span" color="fg.subtle" textStyle="micro" marginLeft={1}>
        (truncated)
      </Box>
    )}
  </Text>
);

/**
 * The collapsed output, faded when it likely overflows: a heuristic rather than a
 * scrollHeight measurement, which flickers under virtualization.
 */
const CollapsedOutput = ({
  output,
  rowHeight,
  onExpand,
}: {
  output: string;
  rowHeight: RowHeight;
  onExpand: () => void;
}) => {
  const { preview, isCut } = collapsedPreviewOf({ text: output, rowHeight });
  const isLikelyOverflowing = isCut || isTextLikelyOverflowing(output);
  return (
    <Box position="relative">
      <Box
        maxHeight={`${COLLAPSED_CELL_HEIGHT_PX[rowHeight]}px`}
        data-row-height={rowHeight}
        overflow="hidden"
        cursor={isLikelyOverflowing ? "pointer" : undefined}
        onClick={isLikelyOverflowing ? onExpand : undefined}
      >
        <OutputText text={preview} isTruncated={false} />
      </Box>
      {isLikelyOverflowing && (
        <Box
          position="absolute"
          bottom={0}
          left="-12px"
          right="-12px"
          height="40px"
          cursor="pointer"
          onClick={onExpand}
          className="cell-fade-overlay"
          css={{
            background: "linear-gradient(to bottom, transparent, var(--chakra-colors-bg-panel))",
            "tr:hover &": {
              background: "linear-gradient(to bottom, transparent, var(--chakra-colors-bg-muted))",
            },
          }}
        />
      )}
    </Box>
  );
};

type CellOutputProps = {
  failure: BatchCellFailure | null;
  output: string;
  targetId: string;
  expanded: boolean;
  rowHeight: RowHeight;
  onExpand: () => void;
};

const CellOutput = ({
  failure,
  output,
  targetId,
  expanded,
  rowHeight,
  onExpand,
}: CellOutputProps) => {
  if (failure) {
    return (
      <CellFailure failure={failure} expanded={expanded} targetId={targetId} onExpand={onExpand} />
    );
  }
  if (!output) {
    return (
      <Text textStyle="bodySm" color="fg.subtle">
        No output
      </Text>
    );
  }
  if (!expanded)
    return <CollapsedOutput output={output} rowHeight={rowHeight} onExpand={onExpand} />;
  return (
    <Box flex={1} overflowY="auto" minHeight={0}>
      <OutputText
        text={output.slice(0, MAX_DISPLAY_CHARS)}
        isTruncated={output.length > MAX_DISPLAY_CHARS}
      />
    </Box>
  );
};

const EvaluatorChip = ({
  result,
  renderEvaluatorResult,
}: {
  result: BatchEvaluatorResult;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
}) => {
  if (renderEvaluatorResult) return <Box>{renderEvaluatorResult({ result })}</Box>;
  return (
    <HStack gap={1} textStyle="micro" color="fg.muted">
      <Text>{result.evaluatorName}</Text>
      {result.score !== null && result.score !== undefined && (
        <Text fontWeight="semibold">{result.score.toFixed(2)}</Text>
      )}
    </HStack>
  );
};

const NO_RESULTS: BatchEvaluatorResult[] = [];

const EvaluatorChips = ({
  results,
  suppressedEvaluatorIds,
  renderEvaluatorResult,
  feedback,
}: {
  /** People's thumbs and comments, beside the evaluators' verdicts. */
  feedback?: ReactNode;
  results: BatchEvaluatorResult[];
  suppressedEvaluatorIds?: Set<string>;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
}) => {
  const visibleResults = results.filter((r) => !suppressedEvaluatorIds?.has(r.evaluatorId));
  if (visibleResults.length === 0 && !feedback) return null;
  return (
    <HStack flexWrap="wrap" gap={1.5} _empty={{ display: "none" }}>
      {visibleResults.map((result) => (
        <EvaluatorChip
          key={result.evaluatorId}
          result={result}
          renderEvaluatorResult={renderEvaluatorResult}
        />
      ))}
      {feedback}
    </HStack>
  );
};

const rowCostLabel = (cost: RowCost): string =>
  cost.evaluations === null
    ? `Cost: ${formatCost(cost.total)}`
    : `Cost: ${formatCost(cost.total)} (target ${formatCost(cost.target)}, evaluations ${formatCost(cost.evaluations)})`;

const CostAndLatency = ({ targetOutput }: { targetOutput: BatchTargetOutput }) => {
  const cost = rowCostOf(targetOutput);
  return (
    <>
      {cost !== null && (
        <MetricBadge testId={`cost-${targetOutput.targetId}`} tooltipLabel={rowCostLabel(cost)}>
          {formatCost(cost.total)}
        </MetricBadge>
      )}
      {targetOutput.duration !== null && (
        <MetricBadge
          testId={`latency-${targetOutput.targetId}`}
          tooltipLabel={`Latency: ${formatLatency(targetOutput.duration)}`}
        >
          {formatLatency(targetOutput.duration)}
        </MetricBadge>
      )}
    </>
  );
};

const TraceActions = ({
  traceId,
  targetId,
  onViewTrace,
  onOpenTrace,
  renderTracePeek,
}: {
  traceId: string;
  targetId: string;
  onViewTrace: () => void;
  onOpenTrace?: (traceId: string) => void;
  renderTracePeek?: RenderTracePeek;
}) => (
  <>
    {onOpenTrace && (
      <Tooltip content="View trace" positioning={{ placement: "top" }} openDelay={100}>
        <Button
          size="xs"
          variant="ghost"
          _hover={{ bg: "bg.emphasized" }}
          onClick={onViewTrace}
          data-testid={`trace-link-${targetId}`}
        >
          <LuListTree />
        </Button>
      </Tooltip>
    )}
    {renderTracePeek?.({ traceId })}
  </>
);

const CopyButton = ({
  targetId,
  hasCopied,
  onCopy,
}: {
  targetId: string;
  hasCopied: boolean;
  onCopy: () => void;
}) => (
  <Tooltip
    content={hasCopied ? "Copied!" : "Copy to clipboard"}
    positioning={{ placement: "top" }}
    openDelay={100}
  >
    <Button
      size="xs"
      variant="ghost"
      _hover={{ bg: "bg.emphasized" }}
      onClick={(e) => {
        e.stopPropagation();
        onCopy();
      }}
      data-testid={`copy-output-${targetId}`}
    >
      {hasCopied ? <LuCheck /> : <LuCopy />}
    </Button>
  </Tooltip>
);

type CellBodyProps = Omit<BatchTargetCellProps, "rowHeight" | "describeFailure"> & {
  expanded: boolean;
  /** The collapsed cell draws its action bar only once it was hovered or focused. */
  showActions?: boolean;
  rowHeight: RowHeight;
  failure: BatchCellFailure | null;
  output: string;
  hasCopied: boolean;
  onCopy: () => void;
  onExpand: () => void;
  onViewTrace: () => void;
  onFeedbackOpenChange: (isOpen: boolean) => void;
};

/** The thumbs and comments of a cell that holds a person-readable output of its own. */
const feedbackOf = ({ props }: { props: CellBodyProps }): ReactNode => {
  const { renderFeedback, rowIndex, targetOutput } = props;
  if (!renderFeedback || rowIndex === undefined || props.isEvaluator) return null;
  return renderFeedback({
    rowIndex,
    targetOutput,
    isRatable: isRatableCell({
      hasOutput: props.output !== "",
      hasError: props.failure !== null,
      isRunning: false,
    }),
    onOpenChange: props.onFeedbackOpenChange,
  });
};

/** The cell's contents, shared by the collapsed cell and its expanded overlay. */
const CellBody = (props: CellBodyProps) => {
  const { targetOutput, expanded, showOutput, showEvaluations, showCostAndLatency } = props;
  const traceId = showOutput ? targetOutput.traceId : null;
  return (
    <>
      {(expanded || props.showActions) && (showOutput || showCostAndLatency) && (
        <HStack
          position="absolute"
          top={-1}
          right={-1}
          gap={0.5}
          zIndex={1}
          className={expanded ? undefined : "cell-action-btn"}
          opacity={expanded ? 1 : 0}
          transition="opacity 0.15s"
          bg="bg.subtle/90"
          borderRadius="md"
          px={0.5}
        >
          {showCostAndLatency && <CostAndLatency targetOutput={targetOutput} />}
          {traceId && (
            <TraceActions
              traceId={traceId}
              targetId={targetOutput.targetId}
              onViewTrace={props.onViewTrace}
              onOpenTrace={props.onOpenTrace}
              renderTracePeek={props.renderTracePeek}
            />
          )}
          {showOutput && props.output && (
            <CopyButton
              targetId={targetOutput.targetId}
              hasCopied={props.hasCopied}
              onCopy={props.onCopy}
            />
          )}
        </HStack>
      )}
      {showOutput && props.isEvaluator && !props.failure && targetOutput.output != null ? (
        <EvaluatorResultCell result={targetOutput.output} />
      ) : (
        showOutput && (
          <CellOutput
            failure={props.failure}
            output={props.output}
            targetId={targetOutput.targetId}
            expanded={expanded}
            rowHeight={props.rowHeight}
            onExpand={props.onExpand}
          />
        )
      )}
      <EvaluatorChips
        results={showEvaluations ? targetOutput.evaluatorResults : NO_RESULTS}
        suppressedEvaluatorIds={props.suppressedEvaluatorIds}
        renderEvaluatorResult={props.renderEvaluatorResult}
        feedback={showOutput ? feedbackOf({ props }) : null}
      />
    </>
  );
};

export function BatchTargetCell({
  targetOutput,
  showOutput = true,
  showEvaluations = true,
  showCostAndLatency = true,
  rowHeight = DEFAULT_ROW_HEIGHT,
  describeFailure,
  onOpenTrace,
  ...rest
}: BatchTargetCellProps) {
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const isFeedbackHeld = useEscapeHold(isFeedbackOpen);
  const { cellRef, isExpanded, position, expand, close } = useExpandedCell({
    isEscapeHeld: isFeedbackHeld,
  });
  const { isRevealed, revealHandlers } = useHoverReveal({ onExpand: expand });
  // {output: "hello"} reads "hello"; {pizza: false} reads as formatted JSON.
  const output = formatTargetOutput(targetOutput.output);
  const { hasCopied, copy } = useCopyText(output);

  const handleViewTrace = useCallback(() => {
    if (!targetOutput.traceId) return;
    close();
    onOpenTrace?.(targetOutput.traceId);
  }, [onOpenTrace, targetOutput.traceId, close]);

  const body = {
    ...rest,
    targetOutput,
    showOutput,
    showEvaluations,
    showCostAndLatency,
    rowHeight,
    onOpenTrace,
    failure: cellFailureOf({ targetOutput, describeFailure }),
    output,
    hasCopied,
    onCopy: copy,
    onExpand: expand,
    onViewTrace: handleViewTrace,
    onFeedbackOpenChange: setIsFeedbackOpen,
  };

  return (
    <>
      <VStack
        ref={cellRef}
        position="relative"
        align="stretch"
        gap={2}
        css={{ "&:hover .cell-action-btn, &:focus-within .cell-action-btn": { opacity: 1 } }}
        {...revealHandlers}
        aria-label={`Result for ${targetOutput.targetId}, press Enter to expand`}
        data-testid={`target-cell-${targetOutput.targetId}`}
      >
        <CellBody {...body} expanded={false} showActions={isRevealed} />
      </VStack>

      {isExpanded && (
        <Portal>
          {/* Invisible backdrop to catch clicks outside */}
          <Box
            position="fixed"
            inset={0}
            zIndex={1000}
            onClick={close}
            data-testid="expanded-cell-backdrop"
          />
          <Box
            position="fixed"
            top={`${position.top - 12}px`}
            left={`${position.left}px`}
            width={`${Math.max(position.width, 250)}px`}
            maxHeight={`calc(100vh - ${position.top - 12}px - 32px)`}
            overflowY="auto"
            bg="bg.panel/75"
            backdropFilter="blur(8px)"
            borderRadius="md"
            boxShadow="0 0 0 2px var(--chakra-colors-border-emphasized), 0 4px 12px color-mix(in srgb, var(--chakra-colors-bg-scrim) 15%, transparent)"
            zIndex={1001}
            display="flex"
            flexDirection="column"
            p={3}
            css={{ animation: "scale-in 0.15s ease-out" }}
          >
            <VStack align="stretch" gap={2} height="100%" position="relative">
              <CellBody {...body} expanded={true} />
            </VStack>
          </Box>
        </Portal>
      )}
    </>
  );
}
