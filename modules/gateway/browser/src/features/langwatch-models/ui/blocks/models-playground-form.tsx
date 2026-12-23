import { Card } from "@langwatch/design-system/card";
import {
  Button,
  Field,
  HStack,
  NativeSelect,
  Spacer,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import {
  type PlaygroundMode,
  PLAYGROUND_MAX_CRITERIA_CHARACTERS,
  PLAYGROUND_MAX_QUESTION_CHARACTERS,
  PLAYGROUND_MAX_TEXT_CHARACTERS,
  PLAYGROUND_MODES,
  playgroundModesOf,
} from "@langwatch/gateway-contract";
import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";
import { Play } from "lucide-react";

import {
  PLAYGROUND_MODE_LABELS,
  playgroundCountText,
  playgroundModels,
  playgroundPriceText,
} from "../../model/playground-run.ts";

export type PlaygroundDraft = Readonly<{
  model: LangWatchHostedModel;
  mode: PlaygroundMode;
  text: string;
  question: string;
  criteria: string;
}>;

/** The one extra field a mode asks for: Decision a question, Judge what to check. */
const MODE_PROMPTS: Readonly<
  Partial<
    Record<
      PlaygroundMode,
      Readonly<{
        field: "question" | "criteria";
        label: string;
        placeholder: string;
        max: number;
        tooLong: string;
      }>
    >
  >
> = {
  decision: {
    field: "question",
    label: "Question",
    placeholder:
      "A yes or no question about the text, for example: Is the customer asking for a refund?",
    max: PLAYGROUND_MAX_QUESTION_CHARACTERS,
    tooLong: "Shorten the question to 1,000 characters to run it.",
  },
  judge: {
    field: "criteria",
    label: "What to check",
    placeholder:
      "What a good answer does, for example: The agent only promises refunds the policy allows.",
    max: PLAYGROUND_MAX_CRITERIA_CHARACTERS,
    tooLong: "Shorten what to check to 2,000 characters to run it.",
  },
};

/** What to run: the model, the mode it offers, the text and the one thing its mode asks. */
export function ModelsPlaygroundForm({
  draft,
  onChange,
  onModelChange,
  onRun,
  isRunning,
  mayRun,
}: {
  draft: PlaygroundDraft;
  onChange: (
    next: Partial<Pick<PlaygroundDraft, "mode" | "text" | "question" | "criteria">>,
  ) => void;
  onModelChange: (modelId: string) => void;
  onRun: () => void;
  isRunning: boolean;
  /** The reader holds models:call; a viewer sees the form but cannot spend. */
  mayRun: boolean;
}) {
  const offered = playgroundModesOf({ model: draft.model.id });
  const price = playgroundPriceText({ model: draft.model, characters: draft.text.trim().length });
  const prompt = MODE_PROMPTS[draft.mode];
  const needsPrompt = prompt !== void 0 && draft[prompt.field].trim().length === 0;
  const textCount = draft.text.trim().length;
  const textTooLong = textCount > PLAYGROUND_MAX_TEXT_CHARACTERS;
  const promptTooLong = prompt !== void 0 && draft[prompt.field].trim().length > prompt.max;
  const canRun =
    mayRun &&
    !isRunning &&
    draft.text.trim().length > 0 &&
    !needsPrompt &&
    !textTooLong &&
    !promptTooLong;

  return (
    <Card variant="panel" data-testid="playground-form">
      <VStack align="stretch" gap={4}>
        <Field.Root disabled={isRunning}>
          <Field.Label>Model</Field.Label>
          <NativeSelect.Root size="sm">
            <NativeSelect.Field
              aria-label="Model"
              value={draft.model.id}
              onChange={(event) => onModelChange(event.currentTarget.value)}
            >
              {playgroundModels().map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </Field.Root>
        <Field.Root disabled={isRunning}>
          <Field.Label>Mode</Field.Label>
          <SegmentedControl
            size="sm"
            aria-label="Mode"
            value={draft.mode}
            disabled={isRunning}
            items={PLAYGROUND_MODES.map((mode) => ({
              value: mode,
              label: PLAYGROUND_MODE_LABELS[mode],
              disabled: isRunning || !offered.includes(mode),
            }))}
            onValueChange={({ value }) => value && onChange({ mode: value as PlaygroundMode })}
          />
        </Field.Root>
        <Field.Root disabled={isRunning} invalid={textTooLong}>
          <Field.Label>Text or a conversation</Field.Label>
          <Textarea
            aria-label="Text or a conversation"
            minHeight="200px"
            placeholder="Paste a message or a conversation"
            value={draft.text}
            onChange={(event) => onChange({ text: event.currentTarget.value })}
          />
          <HStack width="full" gap={3}>
            {textTooLong && (
              <Field.ErrorText>Shorten the text to 8,000 characters to run it.</Field.ErrorText>
            )}
            <Spacer />
            <Text
              fontSize="xs"
              color={textTooLong ? "fg.error" : "fg.muted"}
              data-testid="playground-text-count"
            >
              {playgroundCountText({
                count: textCount,
                max: PLAYGROUND_MAX_TEXT_CHARACTERS,
              })}
            </Text>
          </HStack>
        </Field.Root>
        {prompt && (
          <Field.Root disabled={isRunning} invalid={promptTooLong}>
            <Field.Label>{prompt.label}</Field.Label>
            <Textarea
              aria-label={prompt.label}
              rows={2}
              placeholder={prompt.placeholder}
              value={draft[prompt.field]}
              onChange={(event) => onChange({ [prompt.field]: event.currentTarget.value })}
            />
            {promptTooLong && <Field.ErrorText>{prompt.tooLong}</Field.ErrorText>}
          </Field.Root>
        )}
        <HStack gap={3}>
          {price && (
            <Text fontSize="sm" color="fg.muted" data-testid="playground-price">
              {price}
            </Text>
          )}
          <Spacer />
          <Button
            size="sm"
            colorPalette="orange"
            onClick={onRun}
            disabled={!canRun}
            loading={isRunning}
          >
            <Play size={14} /> Run
          </Button>
        </HStack>
        {!mayRun && (
          <Text fontSize="sm" color="fg.muted" data-testid="playground-view-only">
            You have view-only access: ask an admin to run models.
          </Text>
        )}
      </VStack>
    </Card>
  );
}
