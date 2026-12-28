/**
 * The buttons Langy wrote for this card, in its order: the first is the one it recommends, so it
 * is the only solid one. Under them, each prompt word for word, and what the last click did.
 */

import { Alert, Box, Button, HStack, Text } from "@langwatch/design-system/primitives";
import type { InsightAction } from "@langwatch/insight-contract";
import { useId } from "react";

import type { InsightCardNotice } from "../../behavior/use-insight-card-actions.ts";
import type { InsightCardHolds } from "../../model/insight-team-feed.ts";
import { HeldReason } from "../elements/held-reason.tsx";
import { type InsightAsk, InsightAskPreview } from "../elements/insight-ask-preview.tsx";

const SENT_WORDS = {
  started: {
    title: "Sent to Langy",
    description: "Langy answers in the conversation this insight came from.",
  },
  queued: {
    title: "Queued",
    description: "Langy is still answering in that conversation and reads this next.",
  },
} as const;

/** The edit hold is a visible line, read out with the button; every other hold is a tooltip. */
const FINISH_EDIT_FIRST = "Save or cancel your edit first";

function heldReason({
  action,
  holds,
  isEditingDraft,
}: {
  action: InsightAction;
  holds: InsightCardHolds;
  isEditingDraft: boolean;
}): string | undefined {
  if (action.prompt === "") return holds.dismiss;
  if (holds.send !== undefined) return holds.send;
  return isEditingDraft ? FINISH_EDIT_FIRST : undefined;
}

export function InsightCardActions({
  actions,
  runningActionId,
  holds,
  isEditingDraft,
  onRun,
}: {
  actions: readonly InsightAction[];
  runningActionId: string | null;
  /** Why a button is greyed for this reader on this card, if it is. */
  holds: InsightCardHolds;
  /** An open draft editor holds the sending buttons, so a half-typed edit is never lost or sent. */
  isEditingDraft: boolean;
  onRun: (action: InsightAction) => void;
}) {
  const baseId = useId();
  const promptIdOf = ({ id }: InsightAction) => `${baseId}-${id}`;
  const editHintId = `${baseId}-edit-hint`;
  const asks: InsightAsk[] = actions.flatMap((action) =>
    action.prompt === ""
      ? []
      : [{ promptId: promptIdOf(action), label: action.label, prompt: action.prompt }],
  );
  const isHeldForEdit = actions.some(
    (action) => heldReason({ action, holds, isEditingDraft }) === FINISH_EDIT_FIRST,
  );

  return (
    <>
      <HStack
        as="fieldset"
        aria-label="Langy's actions"
        gap={2}
        marginTop={3}
        flexWrap="wrap"
        minWidth={0}
        border={0}
        padding={0}
      >
        {actions.map((action, index) => (
          <ActionButton
            key={action.id}
            action={action}
            primary={index === 0}
            heldBy={heldReason({ action, holds, isEditingDraft })}
            promptId={action.prompt === "" ? undefined : promptIdOf(action)}
            editHintId={editHintId}
            isRunning={runningActionId === action.id}
            onRun={onRun}
          />
        ))}
        {isHeldForEdit && (
          <Text id={editHintId} textStyle="micro" color="fg.muted">
            {FINISH_EDIT_FIRST}
          </Text>
        )}
      </HStack>
      {asks.length > 0 && <InsightAskPreview asks={asks} />}
    </>
  );
}

function ActionButton({
  action,
  primary,
  heldBy,
  promptId,
  editHintId,
  isRunning,
  onRun,
}: {
  action: InsightAction;
  primary: boolean;
  heldBy: string | undefined;
  /** The prompt preview this button sends, read out as its description. */
  promptId: string | undefined;
  editHintId: string;
  isRunning: boolean;
  onRun: (action: InsightAction) => void;
}) {
  const describedBy = [promptId, heldBy === FINISH_EDIT_FIRST ? editHintId : undefined].filter(
    Boolean,
  );
  return (
    <HeldReason reason={heldBy === FINISH_EDIT_FIRST ? undefined : heldBy}>
      <Button
        size="sm"
        variant={primary ? "solid" : "outline"}
        data-variant={primary ? "primary" : "secondary"}
        colorPalette={primary ? "accent" : undefined}
        disabled={heldBy === FINISH_EDIT_FIRST}
        aria-describedby={describedBy.length > 0 ? describedBy.join(" ") : undefined}
        loading={isRunning}
        onClick={() => onRun(action)}
      >
        {action.label}
      </Button>
    </HeldReason>
  );
}

type NoticeWords = {
  status: "success" | "info" | "warning" | "error";
  title: string;
  description: string;
};

function noticeWords(notice: InsightCardNotice): NoticeWords {
  if (notice.kind === "sent") {
    const status = notice.status === "queued" ? "info" : "success";
    return { ...SENT_WORDS[notice.status], status };
  }
  return {
    status: notice.busy ? "warning" : "error",
    title: notice.title,
    description: notice.description,
  };
}

/** Sent, queued, or why nothing was sent; the next click replaces it. */
export function InsightCardNoticeLine({ notice }: { notice: InsightCardNotice }) {
  const words = noticeWords(notice);
  return (
    <Box marginTop={3} maxWidth="640px">
      <Alert.Root as="output" status={words.status} size="sm">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{words.title}</Alert.Title>
          {words.description && <Alert.Description>{words.description}</Alert.Description>}
        </Alert.Content>
      </Alert.Root>
    </Box>
  );
}
