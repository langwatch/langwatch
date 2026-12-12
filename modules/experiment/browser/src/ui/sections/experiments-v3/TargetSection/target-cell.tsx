import { useDrawer } from "@langwatch/browser-host/drawer";
import { formatLatency } from "@langwatch/design-system/metric-value-formatters";
import {
  Alert,
  Box,
  Button,
  HStack,
  Portal,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { useEscapeKey } from "@langwatch/design-system/use-escape-key";
import { evaluatorMappingGaps } from "@langwatch/experiment-contract/mapping-validation";
import type { SerializedHandledError } from "@langwatch/handled-error";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LuCheck, LuCopy, LuListTree, LuPlay, LuPlus, LuSquare } from "react-icons/lu";

import { useEvaluationsV3Store } from "../../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import { useCodeEvaluatorIds } from "../../../../behavior/experiments-v3/use-evaluator-name.ts";
import { useOpenEvaluatorEditor } from "../../../../behavior/experiments-v3/use-open-evaluator-editor.ts";
import { useTargetName } from "../../../../behavior/experiments-v3/use-target-name.ts";
import { TraceIdPeek } from "../../../../behavior/lent-trace.tsx";
import { describeCellFailure } from "../../../../model/cell-failure.ts";
import type { EvaluatorConfig, TargetConfig } from "../../../../model/experiments-v3/types.ts";
import { isComparisonEvaluator } from "../../../../model/experiments-v3/types.ts";
import { parseLLMError } from "../../../../model/format-llm-error.ts";
import { formatTargetOutput } from "../../../../model/format-target-output.ts";
import { isRatableCell, type CellFeedback } from "../../../../model/result-feedback.ts";
import { EvaluatorResultCell } from "../../../elements/evaluator/evaluator-result-cell.tsx";
import { FeedbackMarker } from "../../../elements/result-feedback/feedback-marker.tsx";
import { FeedbackThumbs } from "../../../elements/result-feedback/feedback-thumbs.tsx";
import { useEscapeHold } from "../../../elements/result-feedback/use-escape-hold.ts";
import { EvaluatorChip } from "./evaluator-chip.tsx";

// Max characters to display for performance reasons
const MAX_DISPLAY_CHARS = 10000;

// Max height for the output content before showing fade (in collapsed mode)
const OUTPUT_MAX_HEIGHT = 120;

type TargetCellContentProps = {
  target: TargetConfig;
  output: unknown;
  evaluatorResults: Record<string, unknown>;
  row: number;
  /**
   * The engine's raw failure string for this cell (from `results.errors`).
   * Not copy — see `domainError`, which is what the customer actually reads.
   */
  error?: string | null;
  /**
   * The failure's stable code (from `results.targetMetadata`). The cell renders
   * the presentation registry's copy for it, so the words stay the same live
   * and after a reload, and stay re-derivable when they are rewritten.
   */
  domainError?: SerializedHandledError;
  /** Whether this cell is currently being executed */
  isLoading?: boolean;
  /** Trace ID for this execution (if available) */
  traceId?: string | null;
  /** Duration/latency for this execution in milliseconds */
  duration?: number | null;
  /** Check if a specific evaluator is currently running */
  isEvaluatorRunning?: (evaluatorId: string) => boolean;
  onAddEvaluator?: () => void;
  /** Handler for running this specific cell */
  onRunCell?: () => void;
  /** Handler for stopping execution */
  onStopCell?: () => void;
  /** Handler for re-running a specific evaluator on this cell */
  onRerunEvaluator?: (evaluatorId: string) => void;
  /** Handler for running an evaluator on all rows with target outputs */
  onRunEvaluatorOnAllRows?: (evaluatorId: string) => void;
  /** Whether any row has a target output for this target */
  hasAnyTargetOutputs?: boolean;
  /** People's verdicts on this output and the writes that change them; absent offers none. */
  feedback?: CellFeedback;
};

function OutputSkeleton() {
  return (
    <VStack align="stretch" gap={1}>
      <Skeleton height="14px" width="80%" />
      <Skeleton height="14px" width="60%" />
    </VStack>
  );
}

/** A failed cell: registry copy for the code; the engine's raw words only on request (ADR-045). */
function CellFailure({
  failure,
  isOpen,
  isErrorExpanded,
  isErrorOverflowing,
  setIsErrorExpanded,
}: {
  failure: NonNullable<ReturnType<typeof describeCellFailure>>;
  isOpen: boolean;
  isErrorExpanded: boolean;
  isErrorOverflowing: boolean;
  setIsErrorExpanded: (expanded: boolean) => void;
}) {
  return (
    <Box position="relative">
      <Alert.Root
        status="error"
        size="sm"
        cursor={isErrorOverflowing && !isErrorExpanded ? "pointer" : undefined}
        onClick={() => setIsErrorExpanded(true)}
        onDoubleClick={isErrorOverflowing ? () => setIsErrorExpanded(false) : undefined}
      >
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title
            lineClamp={isOpen ? undefined : 2}
            userSelect="text"
            whiteSpace="pre-wrap"
            wordBreak="break-word"
          >
            {parseLLMError(failure.title).message /* no-raw-error-toast-ok */}
          </Alert.Title>
          {failure.description && (
            <Alert.Description userSelect="text">{failure.description}</Alert.Description>
          )}
          {/* The engine's own words, for the person debugging the target
              they built — on request (the expanded cell), never as the
              headline. See ADR-045. */}
          {isOpen && failure.raw && failure.raw !== failure.title && (
            <Alert.Description
              opacity={0.7}
              userSelect="text"
              whiteSpace="pre-wrap"
              wordBreak="break-word"
            >
              {parseLLMError(failure.raw).message /* no-raw-error-toast-ok */}
            </Alert.Description>
          )}
        </Alert.Content>
      </Alert.Root>
    </Box>
  );
}

function TruncatedText({ text, isTruncated }: { text: string; isTruncated: boolean }) {
  return (
    <Text textStyle="bodySm" whiteSpace="pre-wrap" wordBreak="break-word">
      {text}
      {isTruncated && (
        <Box as="span" color="fg.subtle" textStyle="micro" marginLeft={1}>
          (truncated)
        </Box>
      )}
    </Text>
  );
}

/** The expanded output: scrollable, with no height cap. */
function ExpandedOutput({
  displayOutput,
  isTruncated,
}: {
  displayOutput: string;
  isTruncated: boolean;
}) {
  return (
    <VStack flex={1} overflowY="auto" minHeight={0} align="start">
      <Text textStyle="eyebrow" color="fg.muted">
        Output
      </Text>
      <TruncatedText text={displayOutput} isTruncated={isTruncated} />
    </VStack>
  );
}

/** The collapsed output: capped in height, fading out when it overflows. */
function CollapsedOutput({
  outputRef,
  displayOutput,
  isTruncated,
  isOverflowing,
  onExpand,
}: {
  outputRef: React.RefObject<HTMLDivElement | null>;
  displayOutput: string;
  isTruncated: boolean;
  isOverflowing: boolean;
  onExpand: () => void;
}) {
  return (
    <Box position="relative">
      <VStack
        ref={outputRef}
        maxHeight={`${OUTPUT_MAX_HEIGHT}px`}
        overflow="hidden"
        cursor={isOverflowing ? "pointer" : undefined}
        onClick={isOverflowing ? onExpand : undefined}
        align="start"
      >
        <TruncatedText text={displayOutput} isTruncated={isTruncated} />
      </VStack>

      {/* Fade overlay for overflowing content */}
      {isOverflowing && (
        <Box
          position="absolute"
          bottom={0}
          left={"-10px"}
          right={"-10px"}
          height="40px"
          cursor="pointer"
          onClick={onExpand}
          className="cell-fade-overlay"
          css={{
            background: "linear-gradient(to bottom, transparent, var(--chakra-colors-bg-panel))",
            "tr:hover &": {
              background: "linear-gradient(to bottom, transparent, var(--chakra-colors-bg-subtle))",
            },
            // Selected row takes priority over hover
            "tr[data-selected='true'] &": {
              background:
                "linear-gradient(to bottom, transparent, var(--chakra-colors-blue-subtle))",
            },
          }}
        />
      )}
    </Box>
  );
}

/** A cell's evaluator chips, and the button that adds another (on hover once some exist). */
function CellEvaluatorChips({
  inExpandedView,
  chipEvaluators,
  evaluatorResults,
  missingMappingsSet,
  isEvaluatorRunning,
  hasTargetOutput,
  hasAnyTargetOutputs,
  target,
  onEdit,
  onRemove,
  onRerunEvaluator,
  onRunEvaluatorOnAllRows,
  onAddEvaluator,
  feedbackMarker,
}: {
  feedbackMarker?: ReactNode;
  inExpandedView: boolean;
  chipEvaluators: EvaluatorConfig[];
  evaluatorResults: TargetCellContentProps["evaluatorResults"];
  missingMappingsSet: Set<string>;
  isEvaluatorRunning?: (evaluatorId: string) => boolean;
  hasTargetOutput: boolean;
  hasAnyTargetOutputs?: boolean;
  target: TargetConfig;
  onEdit: (evaluator: EvaluatorConfig) => void;
  onRemove: (evaluatorId: string) => void;
  onRerunEvaluator?: (evaluatorId: string) => void;
  onRunEvaluatorOnAllRows?: (evaluatorId: string) => void;
  onAddEvaluator?: () => void;
}) {
  return (
    <HStack flexWrap="wrap" gap={1.5}>
      {chipEvaluators.map((evaluator: EvaluatorConfig) => {
        const chipProps = {
          evaluator,
          result: evaluatorResults[evaluator.id],
          hasMissingMappings: missingMappingsSet.has(evaluator.id),
          isRunning: isEvaluatorRunning?.(evaluator.id) ?? false,
          hasTargetOutput,
          hasAnyTargetOutputs,
          targetType: target.type,
          onEdit: () => onEdit(evaluator),
          onRemove: () => onRemove(evaluator.id),
          onRerun: onRerunEvaluator ? () => onRerunEvaluator(evaluator.id) : undefined,
          onRunOnAllRows: onRunEvaluatorOnAllRows
            ? () => onRunEvaluatorOnAllRows(evaluator.id)
            : undefined,
        };
        return <EvaluatorChip key={evaluator.id} {...chipProps} />;
      })}
      {feedbackMarker}
      <Button
        size="xs"
        variant="outline"
        color="fg.muted"
        fontWeight="500"
        onClick={(e) => {
          e.stopPropagation();
          onAddEvaluator?.();
        }}
        justifyContent="flex-start"
        data-testid={`add-evaluator-button-${target.id}`}
        // When evaluators exist, show on hover only (unless in expanded view)
        className={chipEvaluators.length > 0 && !inExpandedView ? "cell-action-btn" : undefined}
        opacity={chipEvaluators.length > 0 && !inExpandedView ? 0 : 1}
        transition="opacity 0.15s"
      >
        <LuPlus />
        {chipEvaluators.length === 0 && <Text>Add evaluator</Text>}
      </Button>
    </HStack>
  );
}

/** A cell's hover actions: latency, trace, copy, then run or stop. */
function CellActionButtons({
  inExpandedView,
  targetId,
  duration,
  traceId,
  rawOutput,
  hasCopied,
  isLoading,
  onViewTrace,
  onCopy,
  onRunCell,
  onStopCell,
  onCloseExpanded,
  feedbackControl,
  isFeedbackOpen,
}: {
  feedbackControl?: ReactNode;
  /** A feedback popover is open: the bar stays so the popover keeps its anchor. */
  isFeedbackOpen?: boolean;
  inExpandedView: boolean;
  targetId: string;
  duration: number | null | undefined;
  traceId: string | null | undefined;
  rawOutput: string;
  hasCopied: boolean;
  isLoading: boolean | undefined;
  onViewTrace: () => void;
  onCopy: () => void;
  onRunCell?: () => void;
  onStopCell?: () => void;
  onCloseExpanded: () => void;
}) {
  // Running from the expanded view closes it.
  const runOrStop = () => {
    if (isLoading && onStopCell) {
      onStopCell();
      return;
    }
    onRunCell?.();
    if (inExpandedView) onCloseExpanded();
  };
  return (
    <HStack
      position="absolute"
      top={-1}
      right={-1}
      gap={0.5}
      zIndex={1}
      className={inExpandedView ? undefined : "cell-action-btn"}
      opacity={inExpandedView || isFeedbackOpen ? 1 : 0}
      transition="opacity 0.15s"
      bg={inExpandedView ? "transparent" : "bg.subtle"}
      borderRadius="md"
      paddingLeft={2}
      paddingRight={0.5}
    >
      {/* Latency display - shows when duration is available */}
      {duration !== null && duration !== undefined && (
        <Tooltip
          content={`Latency: ${formatLatency(duration)}`}
          positioning={{ placement: "top" }}
          openDelay={100}
        >
          <Text
            textStyle="micro"
            color="fg.muted"
            whiteSpace="nowrap"
            px={1}
            data-testid={`latency-${targetId}`}
          >
            {formatLatency(duration)}
          </Text>
        </Tooltip>
      )}
      {/* Trace link button - left of copy button */}
      {traceId && (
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
      {traceId && <TraceIdPeek traceId={traceId} />}
      {/* Copy button - shows when there's output */}
      {rawOutput && (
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
      )}
      {feedbackControl}
      {/* Run/Stop cell button */}
      {onRunCell && (
        <Tooltip
          content={isLoading ? "Stop execution" : "Run this cell"}
          positioning={{ placement: "top" }}
          openDelay={100}
        >
          <Button
            size="xs"
            variant="ghost"
            _hover={{ bg: "bg.emphasized" }}
            onClick={(e) => {
              e.stopPropagation();
              runOrStop();
            }}
            data-testid={`run-cell-${targetId}`}
          >
            {isLoading ? <LuSquare size={12} /> : <LuPlay size={12} />}
          </Button>
        </Tooltip>
      )}
    </HStack>
  );
}

/** Escape closes an open feedback popover first, and only then the expanded cell behind it. */
const closesOnEscape = ({
  isOutputExpanded,
  isFeedbackOpen,
}: {
  isOutputExpanded: boolean;
  isFeedbackOpen: boolean;
}): boolean => isOutputExpanded && !isFeedbackOpen;

/** The cell's feedback marker, and thumbs when this output may be rated. */
const feedbackPartsOf = ({
  feedback,
  targetId,
  state,
  onOpenChange,
}: {
  feedback: CellFeedback | undefined;
  targetId: string;
  state: { isEvaluator: boolean; hasOutput: boolean; hasError: boolean; isRunning: boolean };
  onOpenChange: (isOpen: boolean) => void;
}): { marker: ReactNode; control: ReactNode } => {
  if (!feedback) return { marker: undefined, control: undefined };
  const { entries, mayRate, onRate, onRemove } = feedback;
  return {
    marker: (
      <FeedbackMarker
        targetId={targetId}
        entries={entries}
        mayRate={mayRate}
        onRate={onRate}
        onRemove={onRemove}
        onOpenChange={onOpenChange}
      />
    ),
    control:
      mayRate && !state.isEvaluator && isRatableCell(state) ? (
        <FeedbackThumbs
          targetId={targetId}
          entries={entries}
          onRate={onRate}
          onRemove={onRemove}
          onOpenChange={onOpenChange}
        />
      ) : undefined,
  };
};

export function TargetCellContent({
  target,
  output,
  evaluatorResults,
  error,
  domainError,
  isLoading,
  traceId,
  duration,
  isEvaluatorRunning,
  onAddEvaluator,
  onRunCell,
  onStopCell,
  onRerunEvaluator,
  onRunEvaluatorOnAllRows,
  hasAnyTargetOutputs,
  feedback,
}: TargetCellContentProps) {
  const { openDrawer } = useDrawer();
  const targetName = useTargetName(target);
  const openEvaluatorEditor = useOpenEvaluatorEditor();
  const { evaluators, activeDatasetId, datasets, removeEvaluator } = useEvaluationsV3Store(
    (state) => ({
      evaluators: state.evaluators,
      activeDatasetId: state.activeDatasetId,
      datasets: state.datasets,
      removeEvaluator: state.removeEvaluator,
    }),
  );

  // Code evaluators (DB type "code") route their edit flow to the code editor.
  const codeEvaluatorIds = useCodeEvaluatorIds(evaluators);

  // State for expanded output view
  const [isOutputExpanded, setIsOutputExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [hasCopied, setHasCopied] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);
  const cellRef = useRef<HTMLDivElement>(null);
  const [expandedPosition, setExpandedPosition] = useState({
    top: 0,
    left: 0,
    width: 0,
  });

  // State for expanded error view
  const [isErrorExpanded, setIsErrorExpanded] = useState(false);
  // A feedback popover is open: Escape closes it, not the expanded cell behind it.
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const isFeedbackHeld = useEscapeHold(isFeedbackOpen);

  // Check if content overflows
  useEffect(() => {
    if (outputRef.current) {
      const isContentOverflowing = outputRef.current.scrollHeight > OUTPUT_MAX_HEIGHT;
      setIsOverflowing(isContentOverflowing);
    }
  }, [output]);

  // What this cell says when it failed: registry copy for the code, the raw
  // engine string only when there is no code to read it from.
  const failure = describeCellFailure({ error, domainError });

  // Check if error is likely to overflow 2 lines (~100 chars is a rough heuristic)
  const isErrorOverflowing = (failure?.title.length ?? 0) > 100;

  // Handler to open trace drawer (also closes expanded view)
  const handleViewTrace = useCallback(() => {
    if (!traceId) return;
    setIsOutputExpanded(false);
    openDrawer("traceV2Details", { traceId });
  }, [traceId, openDrawer]);

  // Handler to expand output
  const handleExpandOutput = useCallback(() => {
    if (cellRef.current) {
      // Get the parent td element for proper positioning (same as dataset cells)
      const td = cellRef.current.closest("td");
      if (td) {
        const rect = td.getBoundingClientRect();
        setExpandedPosition({
          top: rect.top,
          left: rect.left,
          width: rect.width,
        });
      }
    }
    setIsOutputExpanded(true);
  }, []);

  // Handler to close expanded output
  const handleCloseExpanded = useCallback(() => {
    setIsOutputExpanded(false);
  }, []);

  useEscapeKey({
    enabled: closesOnEscape({ isOutputExpanded, isFeedbackOpen: isFeedbackHeld }),
    onEscape: handleCloseExpanded,
  });

  // Calculate which evaluators have missing mappings for this target
  const missingMappingsSet = useMemo(
    () =>
      new Set(
        evaluators
          .filter(
            (evaluator) =>
              !evaluatorMappingGaps({
                evaluator,
                datasetId: activeDatasetId,
                targetId: target.id,
                datasets,
              }).isValid,
          )
          .map((evaluator) => evaluator.id),
      ),
    [evaluators, activeDatasetId, target.id, datasets],
  );

  // Use shared utility for consistent output formatting
  // Handles the "single output key" unwrap rule:
  // - {output: "hello"} -> "hello"
  // - {pizza: false} -> '{"pizza": false}' (formatted JSON)
  const rawOutput = formatTargetOutput(output);

  // Truncate for performance (but keep full text for expanded view)
  const isTruncated = rawOutput.length > MAX_DISPLAY_CHARS;
  const displayOutput = isTruncated ? rawOutput.slice(0, MAX_DISPLAY_CHARS) : rawOutput;

  const renderOutput = (expanded: boolean) => {
    // A skeleton whenever this cell is executing, re-runs of filled cells included.
    if (isLoading) return <OutputSkeleton />;
    if (failure) {
      return (
        <CellFailure
          failure={failure}
          isOpen={expanded || isErrorExpanded}
          isErrorExpanded={isErrorExpanded}
          isErrorOverflowing={isErrorOverflowing}
          setIsErrorExpanded={setIsErrorExpanded}
        />
      );
    }
    if (!displayOutput) {
      return (
        <Text textStyle="bodySm" color="fg.subtle">
          No output yet
        </Text>
      );
    }
    if (target.type === "evaluator") {
      return <EvaluatorResultCell result={output} />;
    }
    return expanded ? (
      <ExpandedOutput displayOutput={displayOutput} isTruncated={isTruncated} />
    ) : (
      <CollapsedOutput
        outputRef={outputRef}
        displayOutput={displayOutput}
        isTruncated={isTruncated}
        isOverflowing={isOverflowing}
        onExpand={handleExpandOutput}
      />
    );
  };

  // Render the evaluator chips section. Comparison evaluators (pairwise
  // #5100, N-way #5101) are excluded: they judge target columns against
  // each other and render their own dedicated verdict column, so showing
  // them as a chip on every target reads as N independent evaluations of
  // a single comparison.
  const chipEvaluators = evaluators.filter(
    (evaluator: EvaluatorConfig) => !isComparisonEvaluator(evaluator),
  );

  const feedbackParts = feedbackPartsOf({
    feedback,
    targetId: target.id,
    state: {
      isEvaluator: target.type === "evaluator",
      hasOutput: displayOutput !== "",
      hasError: failure !== null,
      isRunning: isLoading === true,
    },
    onOpenChange: setIsFeedbackOpen,
  });

  const renderEvaluatorChips = (inExpandedView: boolean) => (
    <CellEvaluatorChips
      feedbackMarker={feedbackParts.marker}
      inExpandedView={inExpandedView}
      chipEvaluators={chipEvaluators}
      evaluatorResults={evaluatorResults}
      missingMappingsSet={missingMappingsSet}
      isEvaluatorRunning={isEvaluatorRunning}
      hasTargetOutput={output !== undefined && output !== null}
      hasAnyTargetOutputs={hasAnyTargetOutputs}
      target={target}
      onEdit={(evaluator) =>
        openEvaluatorEditor({
          evaluator,
          target,
          targetName,
          isCodeEvaluator: codeEvaluatorIds.has(evaluator.id),
        })
      }
      onRemove={removeEvaluator}
      onRerunEvaluator={onRerunEvaluator}
      onRunEvaluatorOnAllRows={onRunEvaluatorOnAllRows}
      onAddEvaluator={onAddEvaluator}
    />
  );

  // Copy output to clipboard with feedback
  const handleCopyOutput = useCallback(() => {
    if (rawOutput) {
      void navigator.clipboard.writeText(rawOutput);
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 2000);
    }
  }, [rawOutput]);

  const renderActionButtons = (inExpandedView: boolean) => (
    <CellActionButtons
      inExpandedView={inExpandedView}
      targetId={target.id}
      duration={duration}
      traceId={traceId}
      rawOutput={rawOutput}
      hasCopied={hasCopied}
      isLoading={isLoading}
      onViewTrace={handleViewTrace}
      onCopy={handleCopyOutput}
      onRunCell={onRunCell}
      onStopCell={onStopCell}
      onCloseExpanded={handleCloseExpanded}
      isFeedbackOpen={isFeedbackOpen}
      feedbackControl={feedbackParts.control}
    />
  );

  return (
    <>
      {/* Normal collapsed cell view */}
      <Box
        ref={cellRef}
        position="relative"
        height="100%"
        css={{ "&:hover .cell-action-btn, &:focus-within .cell-action-btn": { opacity: 1 } }}
      >
        <VStack align="stretch" gap={2}>
          {renderActionButtons(false)}
          {renderOutput(false)}
          {renderEvaluatorChips(false)}
        </VStack>
      </Box>

      {/* Expanded cell overlay - same content, just bigger with blue border */}
      {isOutputExpanded && (
        <Portal>
          {/* Invisible backdrop to catch clicks outside */}
          <Box
            position="fixed"
            inset={0}
            zIndex={1000}
            onClick={handleCloseExpanded}
            data-testid="expanded-cell-backdrop"
          />
          {/* Expanded cell - overlaps original with negative offset, blue border */}
          <Box
            position="fixed"
            top={`${expandedPosition.top - 8}px`}
            left={`${expandedPosition.left - 8}px`}
            width={`${Math.max(expandedPosition.width + 16, 250)}px`}
            maxHeight="min(600px, calc(100vh - 32px))"
            bg="bg.panel/75"
            backdropFilter="blur(8px)"
            borderRadius="md"
            boxShadow="0 0 0 2px var(--chakra-colors-border-emphasized), 0 4px 12px color-mix(in srgb, var(--chakra-colors-bg-scrim) 15%, transparent)"
            zIndex={1001}
            display="flex"
            flexDirection="column"
            p={3}
            overflow="hidden"
            css={{
              animation: "scale-in 0.15s ease-out",
            }}
          >
            <VStack align="stretch" gap={2} height="100%" position="relative" overflow="hidden">
              {renderActionButtons(true)}
              <Box flex={1} minHeight={0} overflowY="auto">
                {renderOutput(true)}
              </Box>
              {renderEvaluatorChips(true)}
            </VStack>
          </Box>
        </Portal>
      )}
    </>
  );
}
