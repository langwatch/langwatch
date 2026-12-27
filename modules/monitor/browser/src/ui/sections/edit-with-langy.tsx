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

import type { LangyEdit, LangyWhatField } from "../../behavior/langy/use-langy-edit.ts";
import type { LangyRequest } from "../../behavior/langy/use-langy-request.ts";
import { useProjectFields } from "../../behavior/use-project-fields.ts";
import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { canAskAgain } from "../../model/langy-retry.ts";
import {
  matchedWordsOf,
  removedWordsOf,
  type MatchedItems,
} from "../../model/online-evaluation-langy-edit.ts";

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
function AskOutcome({ request, onRetry }: { request: LangyRequest; onRetry: () => void }) {
  const { isReading, error, answer, hasMoved } = request;
  if (isReading) return null;
  if (error === undefined) return <UnappliedAnswer answer={answer} hasMoved={hasMoved} />;
  return <HandledErrorAlert error={error} {...(canAskAgain(error) ? { onRetry } : {})} />;
}

/** The request, and what came of it while it was not applied. */
function AskLangy({
  edit,
  what,
  projectId,
}: {
  edit: LangyEdit;
  what: WhatToEvaluate;
  projectId: string;
}) {
  const projectFields = useProjectFields({ projectId });
  const { request } = edit;
  const items = what.level === "conversation" ? "conversations" : "traces";
  const ask = () =>
    request.ask({
      projectId,
      spanNames: sentNamesOf(projectFields.spanNames),
      metadataKeys: sentNamesOf(projectFields.metadataKeys),
    });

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
          ref={edit.takeFocus}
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
          value={request.text}
          readOnly={request.isReading}
          onChange={(event) => request.write(event.target.value)}
          onKeyDown={(event) => {
            // Enter also picks a word in an input method; only a finished one asks.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask();
            }
            if (event.key === "Escape") edit.close();
          }}
          data-testid="langy-request"
        />
        <Button
          size="xs"
          colorPalette="purple"
          disabled={!request.canAsk}
          loading={request.isReading}
          loadingText="Reading"
          onClick={ask}
          data-testid="langy-ask"
        >
          Ask
        </Button>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="Close Edit with Langy"
          onClick={edit.close}
        >
          <X size={14} />
        </IconButton>
      </HStack>
      <Box aria-live="polite">
        <AskOutcome request={request} onRetry={ask} />
      </Box>
    </VStack>
  );
}

/** What the row says where Langy left the query as it was. */
const CHANGED_WORDS = {
  level: "Langy changed what is judged",
  endRule: "Langy changed when a conversation ends",
  schedule: "Langy changed when it runs",
} as const satisfies Record<Exclude<LangyWhatField, "query">, string>;

function changedWordsOf({
  changed,
  matched,
  level,
}: {
  changed: LangyWhatField | undefined;
  matched: MatchedItems | undefined;
  level: WhatToEvaluate["level"];
}): ReturnType<typeof matchedWordsOf> {
  if (changed === undefined || changed === "query") return matchedWordsOf({ matched, level });
  return { rest: CHANGED_WORDS[changed] };
}

/** How many match Langy's statement and what it took out, with Keep and Undo. */
function LangyChanged({
  edit,
  what,
  matched,
}: {
  edit: LangyEdit;
  what: WhatToEvaluate;
  matched: MatchedItems | undefined;
}) {
  const { nameOf } = useUpstreamEvaluations();
  const { amount, rest } = changedWordsOf({ changed: edit.changed, matched, level: what.level });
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
        {edit.removed && (
          <Text as="span" display="block" overflowWrap="anywhere" data-testid="langy-removed">
            {removedWordsOf({ removed: edit.removed, nameOf })}
          </Text>
        )}
      </Text>
      <Button size="xs" variant="ghost" onClick={edit.undo} data-testid="langy-undo">
        Undo
      </Button>
      <Button
        ref={edit.takeFocus}
        size="xs"
        variant="outline"
        colorPalette="purple"
        onClick={edit.keep}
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
    return <AskLangy edit={edit} what={what} projectId={projectId} />;
  }
  if (edit.stage === "changed") {
    return <LangyChanged edit={edit} what={what} matched={matched} />;
  }
  return (
    <Button
      ref={edit.takeFocus}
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
