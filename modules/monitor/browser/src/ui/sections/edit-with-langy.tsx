/**
 * Edit with Langy, the row under a statement: its button, then the request in plain words, then
 * how many match with Keep and Undo. A statement the check refused is never applied.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import {
  Alert,
  Box,
  Button,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { MONITOR_QUERY_REQUEST_MAX, type MonitorQueryRewrite } from "@langwatch/monitor-contract";
import { Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useRewriteQuery, type LangyEdit } from "../../behavior/use-langy-edit.ts";
import { useProjectFields } from "../../behavior/use-project-fields.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { canAskAgain } from "../../model/langy-retry.ts";
import { matchedWordsOf, type MatchedItems } from "../../model/online-evaluation-langy-edit.ts";

/** The most names of each kind sent with a request, and the longest one, as the server takes. */
const SENT_NAMES = 200;
const SENT_NAME_LENGTH = 300;

function sentNamesOf(names: readonly string[]): string[] {
  return names
    .filter((name) => name.length > 0 && name.length <= SENT_NAME_LENGTH)
    .slice(0, SENT_NAMES);
}

const UNCHANGED_WORDS = {
  already_asked: "It already asks for that.",
  not_possible: "A query cannot ask for that.",
} as const;

const MOVED_WORDS = "The query changed while Langy was reading it. Ask again.";

/** Moves the focus to what the member's own press just opened, so the keyboard goes on there. */
function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}

function LangyIcon() {
  return (
    <Box color="purple.fg" display="inline-flex" flexShrink={0}>
      <Sparkles size={14} aria-hidden />
    </Box>
  );
}

/** Why Langy's answer left the statement as it was; nothing when it was applied. */
function UnappliedAnswer({
  answer,
  hasMoved,
}: {
  answer: MonitorQueryRewrite | undefined;
  /** Whether the member changed the statement before Langy answered. */
  hasMoved: boolean;
}) {
  if (answer?.outcome === "refused") {
    return (
      <Alert.Root status="warning" size="sm" data-testid="langy-refused">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Langy's query cannot be saved, so yours is unchanged.</Alert.Title>
          <Alert.Description>{answer.issues[0]?.message}</Alert.Description>
        </Alert.Content>
      </Alert.Root>
    );
  }
  const unappliedWords = hasMoved ? MOVED_WORDS : undefined;
  const words = answer?.outcome === "unchanged" ? UNCHANGED_WORDS[answer.reason] : unappliedWords;
  if (!words) return null;
  return (
    <Text textStyle="xs" color="fg.muted" data-testid="langy-unchanged">
      {words}
    </Text>
  );
}

/** The failed ask with its retry, or why the answer was not applied. */
function AskOutcome({
  rewrite,
  hasMoved,
  onRetry,
}: {
  rewrite: ReturnType<typeof useRewriteQuery>;
  hasMoved: boolean;
  onRetry: () => void;
}) {
  if (rewrite.isPending) return null;
  if (!rewrite.isError) return <UnappliedAnswer answer={rewrite.data} hasMoved={hasMoved} />;
  return (
    <HandledErrorAlert error={rewrite.error} {...(canAskAgain(rewrite.error) ? { onRetry } : {})} />
  );
}

/** The request, and what came of it while it was not applied. */
function AskLangy({
  what,
  projectId,
  onRewritten,
  onClose,
}: {
  what: WhatToEvaluate;
  projectId: string;
  onRewritten: (statement: string) => void;
  onClose: () => void;
}) {
  const projectFields = useProjectFields({ projectId });
  const rewrite = useRewriteQuery();
  const [text, setText] = useState("");
  const [hasMoved, setHasMoved] = useState(false);
  // The answer lands on the statement and tab as they are then, not as they were when asked.
  const latest = useRef({ statement: what.statement, onRewritten });
  useEffect(() => {
    latest.current = { statement: what.statement, onRewritten };
  });

  const request = text.trim();
  const items = what.level === "conversation" ? "conversations" : "traces";
  const canAsk = request.length > 0 && what.statement.trim().length > 0;

  const edit = (next: string) => {
    setText(next);
    setHasMoved(false);
    if (rewrite.isError || rewrite.data) rewrite.reset();
  };

  const ask = () => {
    if (rewrite.isPending || !canAsk) return;
    setHasMoved(false);
    const asked = what.statement;
    rewrite.mutate(
      {
        projectId,
        level: what.savedLevel,
        query: what.sentStatement,
        ...(what.isBatch ? { schedule: what.schedule } : {}),
        request,
        spanNames: sentNamesOf(projectFields.spanNames),
        metadataKeys: sentNamesOf(projectFields.metadataKeys),
      },
      {
        onSuccess: (answer) => {
          if (answer.outcome !== "rewritten") return;
          if (latest.current.statement === asked) latest.current.onRewritten(answer.query);
          else setHasMoved(true);
        },
      },
    );
  };

  return (
    <VStack align="stretch" gap={2}>
      <HStack
        gap={2}
        borderWidth="1px"
        borderColor="purple.emphasized"
        borderRadius="lg"
        bg="bg.panel"
        paddingLeft={3}
        paddingRight={1}
        paddingY={1}
      >
        <LangyIcon />
        <Input
          ref={focusOnMount}
          variant="flushed"
          size="sm"
          flex={1}
          minWidth={0}
          height={7}
          borderWidth={0}
          _focusVisible={{ boxShadow: "none" }}
          aria-label="Ask Langy"
          placeholder={`Say which ${items} you want`}
          maxLength={MONITOR_QUERY_REQUEST_MAX}
          value={text}
          readOnly={rewrite.isPending}
          onChange={(event) => edit(event.target.value)}
          onKeyDown={(event) => {
            // Enter also picks a word in an input method; only a finished one asks.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask();
            }
            if (event.key === "Escape") onClose();
          }}
          data-testid="langy-request"
        />
        <Button
          size="xs"
          colorPalette="purple"
          disabled={!canAsk}
          loading={rewrite.isPending}
          loadingText="Reading"
          onClick={ask}
          data-testid="langy-ask"
        >
          Ask
        </Button>
        <IconButton size="xs" variant="ghost" aria-label="Close Edit with Langy" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </HStack>
      <Box aria-live="polite">
        <AskOutcome rewrite={rewrite} hasMoved={hasMoved} onRetry={ask} />
      </Box>
    </VStack>
  );
}

/** How many match Langy's statement, with Keep and Undo. */
function LangyChanged({
  what,
  matched,
  onKeep,
  onUndo,
}: {
  what: WhatToEvaluate;
  matched: MatchedItems | undefined;
  onKeep: () => void;
  onUndo: () => void;
}) {
  const { amount, rest } = matchedWordsOf({ matched, level: what.level });
  return (
    <HStack gap={2} minHeight={8} data-testid="langy-changed">
      <LangyIcon />
      <Text as="output" aria-live="polite" textStyle="sm" color="fg.muted" flex={1} minWidth={0}>
        {amount && (
          <Text as="span" fontWeight="semibold" color="fg">
            {amount}
          </Text>
        )}
        {amount ? ` ${rest}` : rest}
      </Text>
      <Button size="xs" variant="ghost" onClick={onUndo} data-testid="langy-undo">
        Undo
      </Button>
      <Button
        ref={focusOnMount}
        size="xs"
        variant="outline"
        colorPalette="purple"
        onClick={onKeep}
        data-testid="langy-keep"
      >
        Keep
      </Button>
    </HStack>
  );
}

export function EditWithLangy({
  edit,
  what,
  projectId,
  matched,
}: {
  edit: LangyEdit;
  what: WhatToEvaluate;
  projectId: string;
  /** How many items the statement matches a day, where the editor counts them. */
  matched?: MatchedItems | undefined;
}) {
  if (edit.stage === "asking") {
    return (
      <AskLangy what={what} projectId={projectId} onRewritten={edit.apply} onClose={edit.close} />
    );
  }
  if (edit.stage === "changed") {
    return <LangyChanged what={what} matched={matched} onKeep={edit.keep} onUndo={edit.undo} />;
  }
  return (
    <Button
      ref={edit.isReturning ? focusOnMount : undefined}
      alignSelf="flex-start"
      size="xs"
      variant="ghost"
      color="purple.fg"
      disabled={what.statement.trim().length === 0}
      onClick={edit.open}
      data-testid="edit-with-langy"
    >
      <Sparkles size={14} aria-hidden />
      Edit with Langy
    </Button>
  );
}
