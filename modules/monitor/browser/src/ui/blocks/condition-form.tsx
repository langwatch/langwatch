/**
 * The popover body that writes one condition: a field, an operator and a value, plus the key
 * for metadata. A condition the editor cannot put in words shows its SQL instead.
 */
import {
  Alert,
  Button,
  Code,
  HStack,
  Input,
  NativeSelect,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { useId, useState } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  CONVERSATION_ENDED_FIELD_KEY,
  CUSTOM_FIELD_KEY,
  EVALUATION_FIELD_KEY,
  conditionField,
  customConditionWords,
  conditionWordsProblem,
  conditionWordsProblemInput,
  type ConditionFieldKey,
  type ConditionScope,
  type ConditionWords,
  isMicrobatchField,
  isApplicationField,
  offeredConditionFields,
  type QueryCondition,
} from "../../model/online-evaluation-query-words.ts";

const EMPTY_WORDS: ConditionWords = { field: "metadata", op: "=", value: "", key: "" };

/** A conversation has no metadata, so a new condition there starts on its user. */
function emptyWordsFor(scope: ConditionScope): ConditionWords {
  return scope === "conversation" ? { field: "user", op: "=", value: "", key: "" } : EMPTY_WORDS;
}

/** A condition the words cannot say: its SQL as written, and Remove. */
function ConditionSql({
  condition,
  onRemove,
}: {
  condition: QueryCondition;
  onRemove?: () => void;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="condition-sql">
      <Text textStyle="xs" color="fg.muted">
        This condition is kept as written. Change it in the Query tab.
      </Text>
      <Code whiteSpace="pre-wrap" wordBreak="break-word" fontSize="xs" padding={2}>
        {condition.text}
      </Code>
      {onRemove && (
        <HStack justify="flex-end">
          <Button size="xs" variant="outline" onClick={onRemove}>
            Remove
          </Button>
        </HStack>
      )}
    </VStack>
  );
}

/** The draft moved to another field: an operator that field offers, and no key it does not take. */
function onField({ draft, key }: { draft: ConditionWords; key: ConditionFieldKey }) {
  const next = conditionField(key);
  const offered: readonly string[] = next.ops;
  return {
    ...draft,
    field: key,
    op: offered.includes(draft.op) ? draft.op : next.ops[0],
    key: next.needsKey ? draft.key : "",
  };
}

/** The evaluation whose result the condition reads; one that would loop is shown and greyed. */
function UpstreamSelect({
  draft,
  onDraft,
  invalid,
}: {
  draft: ConditionWords;
  onDraft: (draft: ConditionWords) => void;
  invalid?: { input: "key" | "value"; errorId: string };
}) {
  const { choices, nameOf, loadFailure } = useUpstreamEvaluations();
  const picked = draft.key ?? "";
  const isUnlisted = picked !== "" && !choices.some((choice) => choice.id === picked);
  return (
    <VStack align="stretch" gap={2} width="full">
      <NativeSelect.Root size="sm" width="full">
        <NativeSelect.Field
          aria-label="Evaluation"
          aria-invalid={invalid?.input === "key" ? true : undefined}
          aria-describedby={invalid?.input === "key" ? invalid.errorId : undefined}
          value={picked}
          onChange={(event) => onDraft({ ...draft, key: event.target.value })}
        >
          <option value="" disabled>
            Pick an evaluation
          </option>
          {isUnlisted && <option value={picked}>{nameOf(picked) ?? picked}</option>}
          {choices.map((choice) => (
            <option
              key={choice.id}
              value={choice.id}
              disabled={choice.wouldLoop}
              title={choice.wouldLoop ? "Would loop: it already runs after this one" : undefined}
            >
              {choice.wouldLoop ? `${choice.name} (would loop)` : choice.name}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {loadFailure && (
        <Alert.Root status="error" size="sm" data-testid="upstream-load-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Couldn't load the other evaluations.</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={loadFailure.retry}>
            Retry
          </Button>
        </Alert.Root>
      )}
    </VStack>
  );
}

/** The operator and value of a draft, the SQL box of a custom one, or a note when none is taken. */
function ConditionValue({
  draft,
  onDraft,
  invalid,
}: {
  draft: ConditionWords;
  onDraft: (draft: ConditionWords) => void;
  invalid?: { input: "key" | "value"; errorId: string };
}) {
  const field = conditionField(draft.field);
  const takesValue = field.key !== EVALUATION_FIELD_KEY || draft.op === "=";
  if (field.key === CONVERSATION_ENDED_FIELD_KEY) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="conversation-ended-note">
        Runs once a span of the trace marks its conversation as over.
      </Text>
    );
  }
  if (isApplicationField(field.key)) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="live-application-note">
        Leaves out simulations, experiments, playground runs and other tests.
      </Text>
    );
  }
  if (field.key === "error") {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="had-error-note">
        A span in any trace of the conversation ended in an error.
      </Text>
    );
  }
  if (field.key === CUSTOM_FIELD_KEY) {
    return (
      <Textarea
        size="sm"
        aria-label="SQL condition"
        aria-invalid={invalid?.input === "value" ? true : undefined}
        aria-describedby={invalid?.input === "value" ? invalid.errorId : undefined}
        placeholder="TotalCost > 0.01 OR TraceName = 'checkout'"
        fontFamily="mono"
        rows={3}
        value={draft.value}
        onChange={(event) => onDraft({ ...draft, value: event.target.value })}
      />
    );
  }
  return (
    <HStack gap={2}>
      <NativeSelect.Root size="sm" width="110px" flexShrink={0}>
        <NativeSelect.Field
          aria-label="Operator"
          value={draft.op}
          onChange={(event) => onDraft({ ...draft, op: event.target.value })}
        >
          {field.ops.map((op) => (
            <option key={op} value={op}>
              {op}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {takesValue && (
        <Input
          size="sm"
          aria-label="Value"
          aria-invalid={invalid?.input === "value" ? true : undefined}
          aria-describedby={invalid?.input === "value" ? invalid.errorId : undefined}
          placeholder={field.numeric ? "0" : "value"}
          inputMode={field.numeric ? "decimal" : undefined}
          value={draft.value}
          onChange={(event) => onDraft({ ...draft, value: event.target.value })}
        />
      )}
    </HStack>
  );
}

/** The field, key, operator and value inputs over one draft. */
function ConditionInputs({
  draft,
  onDraft,
  invalid,
  allowsCustom,
  scope,
}: {
  draft: ConditionWords;
  onDraft: (draft: ConditionWords) => void;
  /** The input a shown problem is about, and the id of the problem text. */
  invalid?: { input: "key" | "value"; errorId: string };
  allowsCustom: boolean;
  scope: ConditionScope;
}) {
  const field = conditionField(draft.field);
  const offered = offeredConditionFields({ isMicrobatchOn: allowsCustom, scope });
  // A saved condition on a field this scope does not offer still shows what it is.
  const fields = offered.some((option) => option.key === field.key) ? offered : [field, ...offered];
  return (
    <>
      <HStack gap={2} align="stretch">
        <NativeSelect.Root size="sm" width="auto" flexShrink={0}>
          <NativeSelect.Field
            aria-label="Field"
            width="auto"
            value={draft.field}
            onChange={(event) =>
              onDraft(onField({ draft, key: event.target.value as ConditionFieldKey }))
            }
          >
            {fields.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        {field.needsKey && (
          <Input
            size="sm"
            aria-label="Metadata key"
            aria-invalid={invalid?.input === "key" ? true : undefined}
            aria-describedby={invalid?.input === "key" ? invalid.errorId : undefined}
            placeholder="key"
            value={draft.key ?? ""}
            onChange={(event) => onDraft({ ...draft, key: event.target.value })}
          />
        )}
      </HStack>
      {field.key === EVALUATION_FIELD_KEY && (
        <UpstreamSelect draft={draft} onDraft={onDraft} invalid={invalid} />
      )}
      <ConditionValue draft={draft} onDraft={onDraft} invalid={invalid} />
    </>
  );
}

export function ConditionForm({
  condition,
  words,
  onDone,
  onRemove,
  scope = "trace",
  title = "Only when",
}: {
  /** The condition being edited; absent when adding one. */
  condition?: QueryCondition;
  /** Its words, when the editor can say it. */
  words?: ConditionWords;
  onDone: (words: ConditionWords) => void;
  onRemove?: () => void;
  /** Which fields are offered: a trace's, a conversation's or an end condition's. */
  scope?: ConditionScope;
  title?: string;
}) {
  const allowsCustom = useMonitorHost().isEditorEnabled() === true;
  const [draft, setDraft] = useState<ConditionWords>(
    words ?? (condition ? customConditionWords(condition) : emptyWordsFor(scope)),
  );
  const [isTried, setIsTried] = useState(false);
  const errorId = useId();

  const isOffered = !!words && (allowsCustom || !isMicrobatchField(words.field));
  if (condition && !isOffered && !allowsCustom) {
    return <ConditionSql condition={condition} onRemove={onRemove} />;
  }
  const problem = conditionWordsProblem(draft);
  const problemInput = isTried ? conditionWordsProblemInput(draft) : undefined;

  return (
    <VStack
      as="form"
      align="stretch"
      gap={3}
      data-testid="condition-form"
      onSubmit={(event) => {
        event.preventDefault();
        setIsTried(true);
        if (!problem) onDone(draft);
      }}
    >
      <Text textStyle="xs" color="fg.subtle">
        {title}
      </Text>
      <ConditionInputs
        draft={draft}
        onDraft={setDraft}
        invalid={problemInput && { input: problemInput, errorId }}
        allowsCustom={allowsCustom}
        scope={scope}
      />
      {isTried && problem && (
        <Text id={errorId} textStyle="xs" color="fg.error" role="alert">
          {problem}
        </Text>
      )}
      <HStack justify="flex-end" gap={2}>
        {onRemove && (
          <Button size="xs" variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        )}
        <Button size="xs" type="submit">
          Done
        </Button>
      </HStack>
    </VStack>
  );
}
