/**
 * The popover a variable is picked from: the sources of the level, or given the picker's sources,
 * the shared mapping picker over every field; and at trace level a span's output field where the
 * micro-batch runs, which asks for the span and the path first.
 */
import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import {
  type AvailableSource,
  type FieldMapping,
  VariableMappingInput,
} from "@langwatch/design-system/variable-mapping";
import { useId, useState, type ReactElement } from "react";

import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  SPAN_OUTPUT_SOURCE,
  spanOutputProblem,
  type EditorLevel,
  type SpanOutputWords,
  variableSourcesFor,
  type VariableSourceKey,
} from "../../model/online-evaluation-query-words.ts";

function SourceButton({
  label,
  detail,
  testId,
  onClick,
}: {
  label: string;
  detail: string;
  testId: string;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      justifyContent="flex-start"
      height="auto"
      paddingY={1.5}
      onClick={onClick}
      data-testid={testId}
    >
      <VStack align="start" gap={0}>
        <Text textStyle="sm">{label}</Text>
        <Text textStyle="xs" color="fg.muted" fontWeight="normal">
          {detail}
        </Text>
      </VStack>
    </Button>
  );
}

/** The span's name and the path into its output; Add once both can be written. */
function SpanOutputForm({
  onBack,
  onAdd,
}: {
  onBack: () => void;
  onAdd: (words: SpanOutputWords) => void;
}) {
  const [words, setWords] = useState<SpanOutputWords>({ spanName: "", path: "$" });
  const [isTried, setIsTried] = useState(false);
  const errorId = useId();
  const problem = spanOutputProblem(words);
  const shown = isTried ? problem : undefined;
  const isNameProblem = shown !== undefined && !words.spanName.trim();

  return (
    <VStack
      as="form"
      align="stretch"
      gap={3}
      data-testid="span-output-form"
      onSubmit={(event) => {
        event.preventDefault();
        setIsTried(true);
        if (!problem) onAdd(words);
      }}
    >
      <Text textStyle="xs" color="fg.subtle">
        Span output
      </Text>
      <Input
        size="sm"
        aria-label="Span name"
        placeholder="get_order"
        aria-invalid={isNameProblem ? true : undefined}
        aria-describedby={isNameProblem ? errorId : undefined}
        value={words.spanName}
        onChange={(event) => setWords({ ...words, spanName: event.target.value })}
      />
      <Input
        size="sm"
        aria-label="Path"
        placeholder="$.status"
        fontFamily="mono"
        aria-invalid={shown !== undefined && !isNameProblem ? true : undefined}
        aria-describedby={shown !== undefined && !isNameProblem ? errorId : undefined}
        value={words.path}
        onChange={(event) => setWords({ ...words, path: event.target.value })}
      />
      <Text textStyle="xs" color="fg.muted">
        $ reads the whole output. Runs on the one-minute micro-batch.
      </Text>
      {shown && (
        <Text id={errorId} textStyle="xs" color="fg.error" role="alert">
          {shown}
        </Text>
      )}
      <HStack justify="flex-end" gap={2}>
        <Button size="xs" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button size="xs" type="submit">
          Add
        </Button>
      </HStack>
    </VStack>
  );
}

/** The picker's dropdown is portalled outside the popover; a click in it stays in the menu. */
function isInFieldDropdown(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-testid="mapping-dropdown"]') !== null;
}

/** Any field of the level, searched and drilled into as the dataset mapping does it. */
function FieldPicker({
  sources,
  onPick,
}: {
  sources: AvailableSource[];
  onPick: (mapping: FieldMapping) => void;
}) {
  return (
    <VStack align="stretch" gap={1} paddingX={2} paddingY={1.5} data-testid="variable-field-picker">
      <Text textStyle="xs" color="fg.subtle">
        Pick what the judge reads, or type an expression
      </Text>
      <VariableMappingInput
        availableSources={sources}
        onMappingChange={(mapping) => {
          if (mapping) onPick(mapping);
        }}
        placeholder="Search fields..."
        inputTestId="variable-field-search"
      />
    </VStack>
  );
}

export function VariableMenu({
  trigger,
  disabled,
  onPick,
  onPickSpanOutput,
  level = "trace",
  sources,
  onPickMapping,
}: {
  trigger: ReactElement;
  /** A span output reads one trace, so a conversation's menu leaves it out. */
  level?: EditorLevel;
  disabled?: boolean;
  onPick: (source: VariableSourceKey) => void;
  onPickSpanOutput: (words: SpanOutputWords) => void;
  /** The shared picker's sources; given with `onPickMapping`, the menu offers every field. */
  sources?: AvailableSource[];
  /** A picked field or typed expression; return false to keep the menu open. */
  onPickMapping?: (mapping: FieldMapping) => boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useState<"sources" | "span_output">("sources");
  const offersSpanOutput = useMonitorHost().isEditorEnabled() === true && level === "trace";
  const close = () => {
    setIsOpen(false);
    setView("sources");
  };

  return (
    <Popover.Root
      open={isOpen && !disabled}
      onOpenChange={({ open }) => (open ? setIsOpen(true) : close())}
      positioning={{ placement: "bottom-start" }}
      onInteractOutside={(event) => {
        if (isInFieldDropdown(event.detail.originalEvent.target)) event.preventDefault();
      }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild disabled={disabled}>
        {trigger}
      </Popover.Trigger>
      <Popover.Content width="320px" aria-label="Add variable">
        <Popover.Body padding={view === "sources" ? 1 : 3}>
          {view === "sources" ? (
            <VStack align="stretch" gap={0}>
              {sources && onPickMapping ? (
                <FieldPicker
                  sources={sources}
                  onPick={(mapping) => {
                    if (onPickMapping(mapping)) close();
                  }}
                />
              ) : (
                variableSourcesFor(level).map((source) => (
                  <SourceButton
                    key={source.key}
                    label={source.label}
                    detail={source.detail}
                    testId={`variable-source-${source.key}`}
                    onClick={() => {
                      onPick(source.key);
                      close();
                    }}
                  />
                ))
              )}
              {offersSpanOutput && (
                <SourceButton
                  label={SPAN_OUTPUT_SOURCE.label}
                  detail={
                    sources && onPickMapping
                      ? "one field, by its JSON path"
                      : SPAN_OUTPUT_SOURCE.detail
                  }
                  testId={`variable-source-${SPAN_OUTPUT_SOURCE.key}`}
                  onClick={() => setView("span_output")}
                />
              )}
            </VStack>
          ) : (
            <SpanOutputForm
              onBack={() => setView("sources")}
              onAdd={(words) => {
                onPickSpanOutput(words);
                close();
              }}
            />
          )}
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
