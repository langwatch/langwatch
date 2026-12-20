/**
 * The popover a variable is picked from: the sources of the level, and at trace level a span's
 * output where the micro-batch runs, which asks for the span and the path first.
 */
import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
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

export function VariableMenu({
  trigger,
  disabled,
  onPick,
  onPickSpanOutput,
  level = "trace",
}: {
  trigger: ReactElement;
  /** A span output reads one trace, so a conversation's menu leaves it out. */
  level?: EditorLevel;
  disabled?: boolean;
  onPick: (source: VariableSourceKey) => void;
  onPickSpanOutput: (words: SpanOutputWords) => void;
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
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild disabled={disabled}>
        {trigger}
      </Popover.Trigger>
      <Popover.Content width="280px" aria-label="Add variable">
        <Popover.Body padding={view === "sources" ? 1 : 3}>
          {view === "sources" ? (
            <VStack align="stretch" gap={0}>
              {variableSourcesFor(level).map((source) => (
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
              ))}
              {offersSpanOutput && (
                <SourceButton
                  label={SPAN_OUTPUT_SOURCE.label}
                  detail={SPAN_OUTPUT_SOURCE.detail}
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
