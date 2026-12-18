/**
 * The buttons Langy wrote for this card, in its order: the first is the one it recommends, so it
 * is the only solid one. Under them, what happened to the last click, in the card's own words.
 */

import { Alert, Box, Button, HStack } from "@langwatch/design-system/primitives";
import type { InsightAction } from "@langwatch/insight-contract";

import type { InsightCardNotice } from "../../behavior/use-insight-card-actions.ts";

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

/** Why a button is greyed, as its tooltip says it. */
const NO_LANGY_ACCESS = "You need access to Langy to do this";

export function InsightCardActions({
  actions,
  runningActionId,
  canAct,
  onRun,
}: {
  actions: readonly InsightAction[];
  runningActionId: string | null;
  /** False for a member who may read the insight but not talk to Langy. */
  canAct: boolean;
  onRun: (action: InsightAction) => void;
}) {
  return (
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
        <Button
          key={action.id}
          size="sm"
          variant={index === 0 ? "solid" : "outline"}
          data-variant={index === 0 ? "primary" : "secondary"}
          colorPalette={index === 0 ? "accent" : undefined}
          disabled={!canAct}
          title={canAct ? undefined : NO_LANGY_ACCESS}
          loading={runningActionId === action.id}
          onClick={() => onRun(action)}
        >
          {action.label}
        </Button>
      ))}
    </HStack>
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
